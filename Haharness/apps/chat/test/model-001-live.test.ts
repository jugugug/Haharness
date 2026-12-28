import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

interface EphemeralCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(blob: Buffer): string;
  destroy(): void;
}

interface LiveSuiteOptions {
  apiKey: string;
  keySource?: string;
  cap?: number;
  budget?: number;
  stages?: Iterable<string>;
  onlyCases?: Set<string> | null;
  outPath?: string;
  ledgerPath?: string;
  fetchImpl?: typeof globalThis.fetch;
  quiet?: boolean;
}

interface LiveCaseResult {
  stage: number;
  name: string;
  pass: boolean;
  requests: number;
  ms: number;
  error?: string;
  [key: string]: unknown;
}

interface LiveSummary {
  generatedAt: string;
  stages: string[];
  cap: number;
  outboundCount: number;
  passed: number;
  failed: number;
  byCategory: Record<string, number>;
  usage: {
    reportedPromptTokens: number;
    reportedTotalTokens: number;
    reportedCacheHitTokens: number;
    reportedCacheMissTokens: number;
    reportedOcrInputTokens: number;
    reportedOcrOutputTokens: number;
    failedHttpCalls: number;
    abortedCalls: number;
  };
  balanceDelta: Array<{ currency: string; startTotal: string; endTotal: string; spent: string }>;
  ledger?: {
    ledgerFile: string;
    budget: number;
    priorOutbound: number;
    batchOutbound: number;
    cumulativeOutbound: number;
    remainingBudget: number;
    batchCount: number;
    cumulativeByCategory: Record<string, number>;
    cumulativeBalanceDelta: Array<{ currency: string; startTotal: string; endTotal: string; spent: string }>;
  };
  results: LiveCaseResult[];
  calls: Array<{ category: string; status: number; aborted: boolean }>;
}

interface LiveModule {
  createEphemeralCipher(): EphemeralCipher;
  computeBalanceDelta(
    startBalance: { balances?: Array<{ currency: string; totalBalance: string }> } | undefined,
    endBalance: { balances?: Array<{ currency: string; totalBalance: string }> } | undefined,
  ): Array<{ currency: string; startTotal: string; endTotal: string; spent: string }>;
  formatReportTimestamp(date?: Date): string;
  loadLedger(ledgerPath: string, budget: number): {
    budget: number;
    totalOutbound: number;
    byCategory: Record<string, number>;
    reportFiles: string[];
    batches: Array<{ outboundCount: number; reportFile: string }>;
  };
  runModel001LiveSuite(options: LiveSuiteOptions): Promise<LiveSummary>;
}

const liveScriptPath = fileURLToPath(new URL('../../../../apps/chat/test/model-001-live.mjs', import.meta.url));
let cachedLiveMod: Promise<LiveModule> | undefined;

function loadLiveModule(): Promise<LiveModule> {
  cachedLiveMod ??= import(pathToFileURL(liveScriptPath).href) as Promise<LiveModule>;
  return cachedLiveMod;
}

function makeTempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'haharness-m001-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

function makeValidWav(pcmBytes = 1600): Uint8Array {
  const buf = new ArrayBuffer(44 + pcmBytes);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + pcmBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 16000, true); // 16kHz
  view.setUint32(28, 32000, true); // byteRate
  view.setUint16(32, 2, true); // blockAlign
  view.setUint16(34, 16, true); // 16-bit
  writeAscii(36, 'data');
  view.setUint32(40, pcmBytes, true);
  return bytes;
}

function sseResponse(chunks: Record<string, unknown>[]): Response {
  const encoder = new TextEncoder();
  const payload = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(encoder.encode(payload), {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

function extractLastUserText(messages: Array<Record<string, unknown>>): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg?.role !== 'user') continue;
    const content = msg.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .filter((part): part is { type: string; text: string } =>
          typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string')
        .map((part) => part.text)
        .join('\n');
    }
  }
  return '';
}

interface MockServerOptions {
  validKey: string;
  omitThinking?: boolean;
  skipTaskTool?: boolean;
  skipWebTool?: boolean;
  zeroCacheHit?: boolean;
}

function createMockDeepSeekFetch(opts: MockServerOptions): typeof globalThis.fetch {
  let balanceCalls = 0;
  let ocrCalls = 0;

  return async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(urlStr);
    const headers = new Headers(init.headers);
    const auth = headers.get('authorization') ?? '';
    if (auth !== `Bearer ${opts.validKey}`) {
      return Response.json({ error: { message: 'Invalid API key' } }, { status: 401 });
    }

    if (parsed.pathname === '/models') {
      return Response.json({
        data: [
          {
            id: 'deepseek-flash',
            name: 'DeepSeek-V4.1-Flash',
            context_window: 1048576,
            max_output_tokens: 16384,
            input_modalities: ['text', 'image'],
            output_modalities: ['text'],
            effort: { supported_levels: ['low', 'high', 'max'], default_level: 'low' },
          },
          {
            id: 'deepseek-v4-pro',
            name: 'DeepSeek-V4-Pro',
            context_window: 1048576,
            max_output_tokens: 32768,
            input_modalities: ['text'],
            output_modalities: ['text'],
            effort: { supported_levels: ['low', 'high', 'max'], default_level: 'low' },
          },
        ],
      });
    }

    if (parsed.pathname === '/user/balance') {
      balanceCalls++;
      const total = balanceCalls === 1 ? '9.46' : '9.00';
      return Response.json({
        is_available: true,
        balance_infos: [{ currency: 'CNY', total_balance: total, granted_balance: '0.00', topped_up_balance: total }],
      });
    }

    if (parsed.pathname === '/v1/tools/search') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (body.type === 'text_to_image' || body.type === 'image_to_image') {
        return Response.json({
          results: [{
            title: 'SQLite Architecture Overview',
            url: 'https://www.sqlite.org/arch.html',
            site_name: 'SQLite',
            image: { url: 'https://www.sqlite.org/images/arch.png', alt: 'SQLite architecture', width: 800, height: 600 },
          }],
        });
      }
      return Response.json({
        results: [{
          title: 'Write-Ahead Logging',
          url: 'https://www.sqlite.org/wal.html',
          site_name: 'SQLite',
          snippet: 'WAL stands for Write-Ahead Logging. Readers do not block writers and writers do not block readers.',
        }],
      });
    }

    if (parsed.pathname === '/v1/tools/fetch') {
      return Response.json({
        title: 'Write-Ahead Logging',
        content: 'Write-Ahead Logging (WAL) is the default concurrency mechanism in SQLite. ' +
          'In WAL mode, readers do not block writers and a writer does not block readers. ' +
          'Reading and writing can proceed concurrently across separate database connections.',
      });
    }

    if (parsed.pathname === '/v1/tools/ocr') {
      assert.ok(init.body instanceof FormData, 'OCR 必须发送 multipart/form-data');
      ocrCalls++;
      const file = init.body.get('file') as File | null;
      const purpose = String(init.body.get('purpose') ?? 'text_recognition');
      const name = file?.name ?? '';
      let text = 'ORDER-7429 OK';
      if (name.includes('2') || ocrCalls === 4) text = 'PAGE-2 BETA';
      else if (ocrCalls === 3) text = 'PAGE-1 ALPHA';
      return Response.json({
        id: `ocr-mock-${ocrCalls}`,
        purpose,
        page_count: 1,
        pages: [{ index: 0, text, finish_reason: 'stop' }],
        usage: { input_tokens: 180, output_tokens: 16 },
      });
    }

    if (parsed.pathname === '/v1/tools/tts') {
      const body = JSON.parse(String(init.body)) as { text: string; format: 'wav' | 'pcm' };
      assert.ok(!/HIDDEN-COMMENT|HIDDEN-REF|HIDDEN-FOOTNOTE/i.test(body.text), `TTS 不应外发隐藏内容：${body.text}`);
      if (body.format === 'wav') {
        const wav = makeValidWav(1600);
        return new Response(new Uint8Array(wav), { status: 200, headers: { 'content-type': 'audio/wav' } });
      }
      const pcm = new Uint8Array(800);
      return new Response(pcm, { status: 200, headers: { 'content-type': 'audio/pcm' } });
    }

    if (parsed.pathname === '/v1/tools/asr') {
      return Response.json({
        request_id: 'asr-mock-1',
        text: '你好，今天的项目代号是星河305。',
        duration_ms: 1450,
      });
    }

    if (parsed.pathname === '/beta/chat/completions') {
      const body = JSON.parse(String(init.body)) as {
        model: string;
        stream?: boolean;
        messages: Array<Record<string, unknown>>;
      };
      const userText = extractLastUserText(body.messages);
      const usage = { prompt_tokens: 60, completion_tokens: 20, total_tokens: 80 };
      if (body.stream) {
        const cont = userText.includes('mul') ? 'def mul(a, b):\n    return a * b\n' : 'def add(a, b):\n    return a + b\n';
        return sseResponse([
          { model: body.model, choices: [{ delta: { content: cont } }] },
          { model: body.model, choices: [{ delta: {}, finish_reason: 'stop' }], usage },
        ]);
      }
      return Response.json({
        model: body.model,
        choices: [{ message: { role: 'assistant', content: 'def add(a, b):\n    return a + b\n' }, finish_reason: 'stop' }],
        usage,
      });
    }

    if (parsed.pathname === '/chat/completions') {
      const body = JSON.parse(String(init.body)) as {
        model: string;
        stream?: boolean;
        thinking?: { type?: string };
        response_format?: { type?: string };
        messages: Array<Record<string, unknown>>;
        tools?: Array<{ function?: { name?: string } }>;
      };
      const thinkingEnabled = body.thinking?.type === 'enabled';
      const userText = extractLastUserText(body.messages);
      const toolNames = new Set((body.tools ?? []).map((item) => item.function?.name ?? ''));
      const toolMsgs = body.messages.filter((m) => m.role === 'tool');

      const replyText = (text: string, customUsage?: Record<string, number>): Response => {
        const usage = {
          prompt_tokens: 120,
          completion_tokens: 24,
          total_tokens: 144,
          prompt_cache_hit_tokens: 0,
          prompt_cache_miss_tokens: 120,
          ...customUsage,
        };
        if (body.stream) {
          const chunks: Record<string, unknown>[] = [];
          if (thinkingEnabled && !opts.omitThinking) {
            chunks.push({ model: body.model, choices: [{ delta: { reasoning_content: '逐步思考核对中' } }] });
          }
          chunks.push({ model: body.model, choices: [{ delta: { content: text } }] });
          chunks.push({ model: body.model, choices: [{ delta: {}, finish_reason: 'stop' }], usage });
          return sseResponse(chunks);
        }
        return Response.json({
          model: body.model,
          choices: [{
            message: {
              role: 'assistant',
              content: text,
              ...(thinkingEnabled && !opts.omitThinking ? { reasoning_content: '逐步思考核对中' } : {}),
            },
            finish_reason: 'stop',
          }],
          usage,
        });
      };

      const replyToolCall = (id: string, name: string, args: Record<string, unknown>): Response => {
        const usage = {
          prompt_tokens: 110,
          completion_tokens: 22,
          total_tokens: 132,
          prompt_cache_hit_tokens: 0,
          prompt_cache_miss_tokens: 110,
        };
        const argsStr = JSON.stringify(args);
        if (body.stream) {
          const chunks: Record<string, unknown>[] = [];
          if (thinkingEnabled && !opts.omitThinking) {
            chunks.push({ model: body.model, choices: [{ delta: { reasoning_content: '先调用工具查证' } }] });
          }
          chunks.push({
            model: body.model,
            choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: argsStr } }] } }],
          });
          chunks.push({ model: body.model, choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage });
          return sseResponse(chunks);
        }
        return Response.json({
          model: body.model,
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id, type: 'function', function: { name, arguments: argsStr } }],
            },
            finish_reason: 'tool_calls',
          }],
          usage,
        });
      };

      // 流式取消测试：发出首块增量后挂起等待 signal 中止
      if (userText.includes('从 1 数到 200')) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: '1\n' } }] })}\n\n`));
            const abortNow = () => controller.error(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
            if (init.signal?.aborted) abortNow();
            else init.signal?.addEventListener('abort', abortNow, { once: true });
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
      }

      if (body.response_format?.type === 'json_object') {
        return userText.includes('H901')
          ? replyText('{"code":"H901","count":3}')
          : replyText('{"ok":true,"tag":"live"}');
      }

      if (userText.includes('青松站-10')) {
        return replyText('SIM-1009', {
          prompt_tokens: 2894,
          completion_tokens: 4,
          total_tokens: 2898,
          prompt_cache_hit_tokens: 0,
          prompt_cache_miss_tokens: 2894,
        });
      }
      if (userText.includes('青松站-20')) {
        return replyText('SIM-1019', {
          prompt_tokens: 2894,
          completion_tokens: 4,
          total_tokens: 2898,
          prompt_cache_hit_tokens: opts.zeroCacheHit ? 0 : 2688,
          prompt_cache_miss_tokens: opts.zeroCacheHit ? 2894 : 206,
        });
      }

      if (userText.includes('17 加 25') || userText.includes('19 加 23')) {
        return replyText('42');
      }

      if (userText.includes('测试项目代号是什么')) {
        if (toolMsgs.length === 0) return replyToolCall('tc-mem-1', 'memory_search', {});
        return replyText('你的个人记忆中记录的测试项目代号是银杏918。');
      }

      if (userText.includes('South 的数字')) {
        return replyText('South 的数字是 716，扫描页图形的颜色是绿色。');
      }

      if (toolNames.has('vision_inspect')) {
        if (toolMsgs.length === 0) {
          return replyToolCall('tc-vis-1', 'vision_inspect', { ref: 'img1', question: '识别图片上的文字代号和背景颜色' });
        }
        return replyText('图片上的代号是 KITE 839，背景颜色为蓝色。');
      }

      if (userText.includes('字母数字') || userText.includes('英文和数字') || userText.includes('文字代号')) {
        return replyText('图片中的字母数字为 KITE 839，背景颜色是蓝色。');
      }

      if (userText.includes('甲场 09:00-10:00')) {
        if (opts.skipTaskTool) {
          return replyText('甲场与乙场重叠时段为 09:40-10:00，共 20 分钟。');
        }
        if (toolMsgs.length === 0) {
          return replyToolCall('tc-task-1', 'task_manage', {
            action: 'create',
            title: '核对甲乙场排期重叠',
            steps: '比对两场起止时间|计算重叠时段和分钟数',
            start: 'first',
          });
        }
        if (toolMsgs.length === 1) {
          return replyToolCall('tc-task-2', 'task_manage', { action: 'update', complete: 's1,s2' });
        }
        return replyText('核对完成：重叠时段为 09:40-10:00，共 20 分钟。');
      }

      if (userText.includes('我让你怎么称呼我')) {
        return replyText('青岚。');
      }

      if (userText.includes('请记住，我叫青岚')) {
        if (toolMsgs.length === 0) {
          return replyToolCall('tc-save-1', 'memory_save', { text: '我叫青岚', category: 'nickname' });
        }
        return replyText('好的，已记住称呼你为青岚。');
      }

      if (userText.includes('WAL 模式的全称')) {
        if (opts.skipWebTool) {
          return replyText('SQLite 的 WAL 模式全称是 Write-Ahead Logging。');
        }
        if (toolMsgs.length === 0) {
          return replyToolCall('tc-ws-1', 'web_search', { text: 'SQLite WAL mode official documentation' });
        }
        return replyText('WAL 模式全称是 Write-Ahead Logging，来源：[Write-Ahead Logging](https://www.sqlite.org/wal.html)。');
      }

      if (userText.includes('https://www.sqlite.org/wal.html')) {
        if (toolMsgs.length === 0) {
          return replyToolCall('tc-pws-1', 'web_search', { text: 'SQLite WAL readers writers block' });
        }
        if (toolMsgs.length === 1) {
          return replyToolCall('tc-pwr-1', 'web_read', { text: 'https://www.sqlite.org/wal.html' });
        }
        return replyText('SQLite WAL 模式下读写不互相阻塞，来源：[Write-Ahead Logging](https://www.sqlite.org/wal.html)。');
      }

      if (userText.includes('web.image_search')) {
        if (toolMsgs.length === 0) {
          return replyToolCall('tc-img-1', 'web_image_search', { query: 'SQLite architecture diagram', count: 2 });
        }
        return replyText('已找到 SQLite 架构示意图：[SQLite Architecture Overview](https://www.sqlite.org/arch.html)。');
      }

      throw new Error(`未匹配的模拟推理请求: ${userText.slice(0, 80)}`);
    }

    throw new Error(`未预期的测试端点: ${urlStr}`);
  };
}

test('createEphemeralCipher 进程内随机 AES-256-GCM 密文脱离内存密钥不可还原，且不向磁盘残留明文', async (t) => {
  const mod = await loadLiveModule();
  const secret = 'sk-mock-ephemeral-secret-99887766';
  const cipherA = mod.createEphemeralCipher();
  const cipherB = mod.createEphemeralCipher();

  assert.equal(cipherA.isAvailable(), true);
  const blob1 = cipherA.encrypt(secret);
  const blob2 = cipherA.encrypt(secret);
  assert.notEqual(blob1.toString('hex'), blob2.toString('hex'), '随机 IV 应使同明文产生不同密文');
  assert.equal(cipherA.decrypt(blob1), secret);
  assert.ok(!blob1.toString('utf8').includes(secret));
  assert.ok(!blob1.toString('base64').includes(Buffer.from(secret).toString('base64')));

  // 脱离原内存密钥不可解密，篡改认证标签亦被拒绝
  assert.throws(() => cipherB.decrypt(blob1));
  const tampered = Buffer.from(blob1);
  tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
  assert.throws(() => cipherA.decrypt(tampered));

  // destroy 清零密钥后禁止继续加解密
  cipherA.destroy();
  cipherB.destroy();
  assert.equal(cipherA.isAvailable(), false);
  assert.throws(() => cipherA.encrypt(secret));
  assert.throws(() => cipherA.decrypt(blob1));

  // 通过 Stage 1 实测流程验证落盘密文校验与零密钥泄露
  const dir = makeTempDir(t);
  const outPath = join(dir, 'stage1-report.json');
  const summary = await mod.runModel001LiveSuite({
    apiKey: secret,
    cap: 20,
    stages: ['1'],
    outPath,
    fetchImpl: createMockDeepSeekFetch({ validKey: secret }),
    quiet: true,
  });
  assert.equal(summary.failed, 0, JSON.stringify(summary.results));
  const mgrCase = summary.results.find((r) => r.name === 'account-manager-temp-save-refresh-delete');
  assert.ok(mgrCase?.pass);
  assert.equal(mgrCase.diskCipherVerified, true);
  assert.equal(mgrCase.reloadedConfigured, true);
  assert.equal(mgrCase.removedDeleted, true);
  assert.equal(mgrCase.masked, 'sk-••••7766');
  const savedReport = readFileSync(outPath, 'utf8');
  assert.ok(!savedReport.includes(secret), '报告文件绝不可包含密钥明文');
});

test('五阶段模拟实测全部通过，Task/pages/actions/thinking/usage/balance 统计准确且无 undefined 残留', async (t) => {
  const mod = await loadLiveModule();
  const dir = makeTempDir(t);
  const outPath = join(dir, 'full-report.json');
  const secret = 'sk-mock-full-suite-secret-55443322';

  const summary = await mod.runModel001LiveSuite({
    apiKey: secret,
    cap: 120,
    stages: ['1', '2', '3', '4', '5'],
    outPath,
    fetchImpl: createMockDeepSeekFetch({ validKey: secret }),
    quiet: true,
  });

  assert.equal(summary.failed, 0, JSON.stringify(summary.results.filter((r) => !r.pass)));
  assert.equal(summary.passed, 27);
  assert.ok(!JSON.stringify(summary.results).includes('undefined'), '结果字段不得出现 undefined 字符串');

  const taskCase = summary.results.find((r) => r.name === 'pro-agent-task-and-memory');
  assert.ok(taskCase);
  assert.equal(taskCase.taskStatus, 'completed');
  assert.equal(taskCase.taskCompleted, 2);
  assert.equal(taskCase.taskTotal, 2);
  assert.equal(taskCase.taskUnresolved, false);
  assert.equal(typeof taskCase.taskProgress, 'string');
  assert.ok(!(taskCase.taskProgress as string).includes('undefined'));
  assert.ok((taskCase.taskActions as string[]).includes('管理任务清单'));

  const webCase = summary.results.find((r) => r.name === 'agent-web-search-e2e');
  assert.ok(webCase);
  assert.ok((webCase.webToolCalls as number) >= 1);
  assert.ok((webCase.pagesCount as number) >= 1);
  assert.ok(Array.isArray(webCase.actions) && webCase.actions.length >= 1);

  const proVisCase = summary.results.find((r) => r.name === 'pro-vision-flow');
  assert.ok(proVisCase);
  assert.ok(
    (proVisCase.actions as Array<{ auxiliary: string | null; status: string }>)
      .some((a) => a.auxiliary === 'DeepSeek Flash' && a.status === 'success'),
  );

  const thinkToolCase = summary.results.find((r) => r.name === 'thinking-tool-roundtrip');
  assert.ok(thinkToolCase);
  assert.equal(thinkToolCase.flashThinkingConfirmed, true);
  assert.equal(thinkToolCase.proThinkingConfirmed, true);
  assert.equal(thinkToolCase.streamAbortedCleanly, true);

  assert.ok(summary.usage.reportedPromptTokens > 0);
  assert.ok(summary.usage.reportedTotalTokens > 0);
  assert.ok(summary.usage.reportedCacheHitTokens > 0);
  assert.ok(summary.usage.reportedOcrInputTokens > 0);
  assert.ok(summary.usage.failedHttpCalls >= 1);
  assert.ok(summary.usage.abortedCalls >= 1);
  assert.deepEqual(summary.balanceDelta, [{
    currency: 'CNY',
    startTotal: '9.46',
    endTotal: '9.00',
    spent: '0.46',
  }]);
  assert.equal(existsSync(outPath), true);
  assert.ok(!readFileSync(outPath, 'utf8').includes(secret));
});

test('多批次累计台账（--ledger / --budget）强制执行累计上限并独立留存每批报告不覆盖', async (t) => {
  const mod = await loadLiveModule();
  const dir = makeTempDir(t);
  const ledgerPath = join(dir, 'ledger.json');
  const out1 = join(dir, `batch-1-${mod.formatReportTimestamp(new Date(2026, 11, 28, 12, 0, 1, 10))}.json`);
  const out2 = join(dir, `batch-2-${mod.formatReportTimestamp(new Date(2026, 11, 28, 12, 0, 2, 20))}.json`);
  const secret = 'sk-mock-ledger-secret-11223344';

  assert.match(mod.formatReportTimestamp(new Date(2026, 11, 28, 9, 5, 3, 7)), /^20261228-090503-007$/);
  assert.deepEqual(
    mod.computeBalanceDelta(
      { balances: [{ currency: 'CNY', totalBalance: '10.0005' }] },
      { balances: [{ currency: 'CNY', totalBalance: '9.9980' }] },
    ),
    [{ currency: 'CNY', startTotal: '10.0005', endTotal: '9.9980', spent: '0.0025' }],
  );

  // 第 1 批：account-verify (2 req) + invalid-key (1 req) + end-balance (1 req) = 4 req
  const b1 = await mod.runModel001LiveSuite({
    apiKey: secret,
    cap: 10,
    budget: 6,
    stages: ['1'],
    onlyCases: new Set(['account-invalid-key-rejected']),
    outPath: out1,
    ledgerPath,
    fetchImpl: createMockDeepSeekFetch({ validKey: secret }),
    quiet: true,
  });
  assert.equal(b1.failed, 0);
  assert.equal(b1.outboundCount, 4);
  assert.equal(b1.ledger?.cumulativeOutbound, 4);
  assert.equal(b1.ledger?.remainingBudget, 2);
  assert.equal(b1.ledger?.batchCount, 1);

  // 第 2 批：剩余累计预算 2，account-verify 用完后第 3 次请求被累计硬上限拦截
  const b2 = await mod.runModel001LiveSuite({
    apiKey: secret,
    cap: 10,
    budget: 6,
    stages: ['1'],
    onlyCases: new Set(['account-invalid-key-rejected']),
    outPath: out2,
    ledgerPath,
    fetchImpl: createMockDeepSeekFetch({ validKey: secret }),
    quiet: true,
  });
  assert.equal(b2.outboundCount, 2);
  assert.equal(b2.failed, 1);
  assert.equal((b2 as unknown as { budgetExceeded?: boolean }).budgetExceeded, true);
  const failedCase = b2.results.find((r) => r.name === 'account-invalid-key-rejected');
  assert.equal(failedCase?.pass, false);
  assert.match(failedCase?.error ?? '', /多批次累计实测硬上限 6/);
  assert.equal(b2.ledger?.cumulativeOutbound, 6);
  assert.equal(b2.ledger?.remainingBudget, 0);
  assert.equal(b2.ledger?.batchCount, 2);

  // 第 3 批：验证 mid-case 触发累计上限（新 ledger budget=1，account-verify 在第 2 次请求被拦截）
  const midLedger = join(dir, 'ledger-mid.json');
  const midOut = join(dir, 'batch-mid.json');
  const bMid = await mod.runModel001LiveSuite({
    apiKey: secret,
    cap: 10,
    budget: 1,
    stages: ['1'],
    onlyCases: new Set(['account-invalid-key-rejected']),
    outPath: midOut,
    ledgerPath: midLedger,
    fetchImpl: createMockDeepSeekFetch({ validKey: secret }),
    quiet: true,
  });
  assert.equal(bMid.outboundCount, 1);
  assert.equal(bMid.failed, 2);
  assert.equal((bMid as unknown as { budgetExceeded?: boolean }).budgetExceeded, true);
  assert.match(bMid.results.find((r) => r.name === 'account-verify-models-and-balance')?.error ?? '', /多批次累计实测硬上限 1/);
  assert.match(bMid.results.find((r) => r.name === 'account-invalid-key-rejected')?.error ?? '', /多批次累计实测硬上限 1/);

  // 两批报告均独立留存未覆盖，台账准确累计
  assert.equal(existsSync(out1), true);
  assert.equal(existsSync(out2), true);
  const savedLedger = mod.loadLedger(ledgerPath, 6);
  assert.equal(savedLedger.totalOutbound, 6);
  assert.deepEqual(savedLedger.reportFiles, [out1, out2]);
  assert.equal(savedLedger.batches.length, 2);
});

test('关键验收断言防误判：缺失思考信号、Task 清单、网页来源或 KV Cache 命中时明确失败', async (t) => {
  const mod = await loadLiveModule();
  const dir = makeTempDir(t);
  const secret = 'sk-mock-negative-secret-66778899';

  // 1. 开启思考档位却未返回 reasoning_content
  const noThink = await mod.runModel001LiveSuite({
    apiKey: secret,
    cap: 20,
    stages: ['2'],
    onlyCases: new Set(['flash-effort-high']),
    outPath: join(dir, 'neg-think.json'),
    fetchImpl: createMockDeepSeekFetch({ validKey: secret, omitThinking: true }),
    quiet: true,
  });
  assert.equal(noThink.failed, 1);
  assert.match(noThink.results.find((r) => r.name === 'flash-effort-high')?.error ?? '', /思考流信号/);

  // 2. @Task 仅口头答对数字而未实际调用 task.manage 创建清单
  const noTask = await mod.runModel001LiveSuite({
    apiKey: secret,
    cap: 20,
    stages: ['3'],
    onlyCases: new Set(['pro-agent-task-and-memory']),
    outPath: join(dir, 'neg-task.json'),
    fetchImpl: createMockDeepSeekFetch({ validKey: secret, skipTaskTool: true }),
    quiet: true,
  });
  assert.equal(noTask.failed, 1);
  assert.match(noTask.results.find((r) => r.name === 'pro-agent-task-and-memory')?.error ?? '', /实际创建任务清单/);

  // 3. 联网问答未实际调用 Search/Fetch 工具
  const noWeb = await mod.runModel001LiveSuite({
    apiKey: secret,
    cap: 20,
    stages: ['4'],
    onlyCases: new Set(['agent-web-search-e2e']),
    outPath: join(dir, 'neg-web.json'),
    fetchImpl: createMockDeepSeekFetch({ validKey: secret, skipWebTool: true }),
    quiet: true,
  });
  assert.equal(noWeb.failed, 1);
  assert.match(noWeb.results.find((r) => r.name === 'agent-web-search-e2e')?.error ?? '', /独立 Search\/Fetch/);

  // 4. 长前缀第二轮未观测到 KV Cache 命中
  const noCache = await mod.runModel001LiveSuite({
    apiKey: secret,
    cap: 20,
    stages: ['5'],
    onlyCases: new Set(['kv-cache-stats-live']),
    outPath: join(dir, 'neg-cache.json'),
    fetchImpl: createMockDeepSeekFetch({ validKey: secret, zeroCacheHit: true }),
    quiet: true,
  });
  assert.equal(noCache.failed, 1);
  assert.match(noCache.results.find((r) => r.name === 'kv-cache-stats-live')?.error ?? '', /KV Cache 命中/);
});
