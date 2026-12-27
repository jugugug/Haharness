import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble, createHacore, type Runtime } from '@haharness/hacore';
import { installContext } from '@haharness/context';
import { boundedLoop, runLoop } from '@haharness/loop';
import {
  createDeepSeekAsr,
  createDeepSeekTts,
  generateMessage,
  ModelError,
  synthesizeSpeech,
  transcribeAudio,
  type GeneratedMessage,
  type MessageInput,
} from '@haharness/model';
import { Conversations, chatSources, extractVisibleSpeechText, runHostAsr, runHostTts } from '@haharness/chat/conversations';

const noop = () => {};

function desktopCounter() {
  return {
    estimated: true,
    count: ({ parts }: { parts: readonly string[] }) =>
      parts.reduce((n, text) => n + 10 + Math.ceil(Buffer.byteLength(text) / 2), 0),
  };
}

function makePcmWav(sampleRate = 16000, samples = 320): Uint8Array {
  const dataBytes = samples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const put = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  put(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  put(8, 'WAVE');
  put(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  put(36, 'data');
  view.setUint32(40, dataBytes, true);
  return new Uint8Array(buf);
}

test('宿主侧 ASR / TTS：强制外发确认、零 Agent 工具暴露、取消中断与错误传播', async (t) => {
  const wav = makePcmWav(16000, 400);
  let asrCalls = 0;
  let ttsCalls = 0;
  let lastTtsBody: Record<string, unknown> | undefined;
  let hangNext = false;

  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    const target = String(url);
    if (hangNext) {
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')));
      });
    }
    if (target.endsWith('/v1/tools/asr')) {
      asrCalls++;
      return Response.json({ request_id: 'host-asr-1', text: '@深度研究 帮我整理会议纪要', duration_ms: 950 });
    }
    if (target.endsWith('/v1/tools/tts')) {
      ttsCalls++;
      lastTtsBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return new Response(new Blob([wav]), { headers: { 'Content-Type': 'audio/wav' } });
    }
    throw new Error('unexpected url: ' + target);
  });

  const core = createHacore();
  core.register(transcribeAudio, createDeepSeekAsr({ apiKey: 'sk-offline' }));
  core.register(synthesizeSpeech, createDeepSeekTts({ apiKey: 'sk-offline' }));

  // 未确认外发 -> 零网络请求
  await assert.rejects(
    runHostAsr(core, { confirmed: false, fileName: 'a.wav', mimeType: 'audio/wav', bytes: wav }),
    /确认外发授权/,
  );
  await assert.rejects(
    runHostTts(core, { confirmed: false, text: '测试朗读' }),
    /确认外发授权/,
  );
  assert.equal(asrCalls, 0);
  assert.equal(ttsCalls, 0);

  // 确认后正常调用
  const asr = await runHostAsr(core, { confirmed: true, fileName: 'memo.wav', mimeType: 'audio/wav', bytes: wav });
  assert.equal(asr.text, '@深度研究 帮我整理会议纪要');
  assert.equal(asr.durationMs, 950);
  assert.equal(asrCalls, 1);

  const tts = await runHostTts(core, { confirmed: true, text: '这是可见回答正文。', voiceId: 'tide' });
  assert.equal(tts.format, 'wav');
  assert.deepEqual(tts.audio, wav);
  assert.equal(lastTtsBody?.text, '这是可见回答正文。');
  assert.equal(lastTtsBody?.voice_id, 'tide');
  assert.equal(ttsCalls, 1);

  // 取消中断
  hangNext = true;
  const ac = new AbortController();
  const pending = runHostTts(core, { confirmed: true, text: '取消朗读' }, ac.signal);
  setTimeout(() => ac.abort(), 15);
  await assert.rejects(pending, (e: unknown) => e instanceof ModelError && e.message.includes('已停止生成'));
  hangNext = false;

  // 语音能力绝不暴露到 Agent 工具目录或提及菜单
  const seenToolIds: string[] = [];
  const runtime: Runtime = assemble([...chatSources, {
    id: 'stage5-voice-isolation',
    install(host) {
      installContext(host, desktopCounter());
      host.register(runLoop, boundedLoop);
      host.register(transcribeAudio, createDeepSeekAsr({ apiKey: 'sk-offline' }));
      host.register(synthesizeSpeech, createDeepSeekTts({ apiKey: 'sk-offline' }));
      host.register(generateMessage, async (input: MessageInput): Promise<GeneratedMessage> => {
        seenToolIds.push(...input.tools.map((tool) => tool.id));
        return { model: 'deepseek-flash', text: '普通回答' };
      });
    },
  }]);
  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());
  assert.ok(!db.choices().some((c) => /voice|audio|asr|tts|语音|朗读/i.test(c.id + c.title)));
  await db.ask('v-iso', { type: 'send', question: '请帮我录音并朗读' }, noop, noop);
  assert.ok(!seenToolIds.some((id) => /voice|audio|asr|tts/i.test(id)));
});

test('KV Cache 统计在 Chat + Loop 中如实传递，缺失不虚报，不重复计入总用量，普通对话无多余请求', async (t) => {
  let stepMode: 'known' | 'missing' | 'partialMulti' = 'known';
  let calls = 0;

  const runtime: Runtime = assemble([...chatSources, {
    id: 'stage5-cache',
    install(host) {
      installContext(host, desktopCounter());
      host.register(runLoop, boundedLoop);
      host.register(generateMessage, async (input: MessageInput): Promise<GeneratedMessage> => {
        calls++;
        // 普通对话不得带有 responseFormat 或 prefixCompletion
        assert.equal(input.responseFormat, undefined);
        assert.equal(input.prefixCompletion, undefined);
        if (stepMode === 'known') {
          return {
            model: 'deepseek-flash',
            text: '已知缓存回答',
            promptTokens: 300,
            totalTokens: 380,
            cacheHitTokens: 256,
            cacheMissTokens: 44,
          };
        }
        if (stepMode === 'missing') {
          return {
            model: 'deepseek-flash',
            text: '未返回缓存字段的回答',
            promptTokens: 150,
            totalTokens: 200,
          };
        }
        // partialMulti: 第一步带缓存统计，第二步缺失 -> 整轮应记未知（undefined），不虚报
        const last = input.messages.at(-1);
        if (last?.role === 'user') {
          return {
            model: 'deepseek-flash',
            text: '',
            totalTokens: 100,
            cacheHitTokens: 64,
            cacheMissTokens: 36,
            toolCalls: [{ id: 'm1', name: 'memory.search', arguments: JSON.stringify({ query: 'test' }) }],
          };
        }
        return {
          model: 'deepseek-flash',
          text: '多步部分缺失回答',
          promptTokens: 220,
          totalTokens: 180,
        };
      });
    },
  }]);

  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());

  const r1 = await db.ask('c1', { type: 'send', question: '你好' }, noop, noop);
  const a1 = r1.thread.messages.at(-1)!;
  assert.equal(calls, 1);
  assert.equal(a1.totalTokens, 380);
  assert.equal(a1.cacheHitTokens, 256);
  assert.equal(a1.cacheMissTokens, 44);

  stepMode = 'missing';
  const r2 = await db.ask('c2', { type: 'send', question: '再问一次' }, noop, noop);
  const a2 = r2.thread.messages.at(-1)!;
  assert.equal(a2.totalTokens, 200);
  assert.equal(a2.cacheHitTokens, undefined);
  assert.equal(a2.cacheMissTokens, undefined);

  stepMode = 'partialMulti';
  const r3 = await db.ask('c3', { type: 'send', question: '查一下记忆' }, noop, noop);
  const a3 = r3.thread.messages.at(-1)!;
  assert.equal(a3.totalTokens, 280);
  assert.equal(a3.cacheHitTokens, undefined);
  assert.equal(a3.cacheMissTokens, undefined);
});

test('Issue #4: 语音朗读基于 Markdown 语法树单次提取可见正文，剔除跨行引用、未使用脚注、HTML 与链接目标且保护代码正文', async (t) => {
  // 1. Codex 复现场景：跨行引用链接定义 + 未使用的 GFM 脚注定义，界面仅显示「资料」
  const codexSample = [
    '[资料][test]',
    '',
    '[test]:',
    '  https://example.org/REF-MARKER',
    '',
    '[^note]: UNUSED-FOOTNOTE',
  ].join('\n');
  assert.equal(extractVisibleSpeechText(codexSample), '资料');

  // 2. 综合场景：标题、HTML 注释/原始块/内联标签、链接、图片 alt、已引用与未引用脚注、代码块与行内代码中的 Markdown/HTML
  const sample = [
    '# 标题一',
    '',
    '可见开头 <!-- SECRET-HTML-COMMENT --> <span>内联可见</span> 继续。',
    '',
    '<div style="display:none">',
    'SECRET-HIDDEN-DIV-BLOCK',
    '</div>',
    '',
    '请看 [公开指南](https://internal.example.invalid/secret?token=xyz "隐藏标题") 和 [引用链接][r1] 以及 ![蓝底图卡](https://cdn.example.invalid/img.png)[^used]。',
    '',
    '[r1]:',
    '  https://internal.example.invalid/ref-secret',
    '  "ref-title"',
    '',
    '[^used]: 被引用脚注可见说明。',
    '[^unused]: NEVER-SEND-UNUSED-FOOTNOTE',
    '',
    '行内代码 `<div>VISIBLE-CODE</div>` 与 `[keep](https://code.example/keep)` 保持可见。',
    '',
    '```markdown',
    '[literal][ref]',
    '[ref]:',
    '  https://code.example/LITERAL-KEEP',
    '<!-- CODE-COMMENT-KEEP -->',
    '```',
  ].join('\n');

  const extracted = extractVisibleSpeechText(sample);
  assert.match(extracted, /标题一/);
  assert.match(extracted, /可见开头 内联可见 继续。/);
  assert.match(extracted, /请看 公开指南 和 引用链接 以及 蓝底图卡。/);
  assert.match(extracted, /被引用脚注可见说明。/);
  assert.match(extracted, /<div>VISIBLE-CODE<\/div>/);
  assert.match(extracted, /\[keep\]\(https:\/\/code\.example\/keep\)/);
  assert.match(extracted, /https:\/\/code\.example\/LITERAL-KEEP/);
  assert.match(extracted, /<!-- CODE-COMMENT-KEEP -->/);
  assert.doesNotMatch(extracted, /SECRET-HTML-COMMENT/);
  assert.doesNotMatch(extracted, /SECRET-HIDDEN-DIV-BLOCK/);
  assert.doesNotMatch(extracted, /internal\.example\.invalid/);
  assert.doesNotMatch(extracted, /token=xyz/);
  assert.doesNotMatch(extracted, /cdn\.example\.invalid/);
  assert.doesNotMatch(extracted, /隐藏标题|ref-title/);
  assert.doesNotMatch(extracted, /NEVER-SEND-UNUSED-FOOTNOTE/);
  assert.doesNotMatch(extracted, /Footnotes|↩/);

  // 仅含不可见内容（HTML 注释 / 未使用脚注 / 纯引用定义）时，提取为空并在宿主侧直接拒绝外发（零网络调用）
  assert.equal(extractVisibleSpeechText('<!-- ONLY-INVISIBLE -->'), '');
  assert.equal(extractVisibleSpeechText('[^only]: UNUSED-ONLY\n\n[def]:\n  https://example.org/hidden'), '');

  const sentBodies: Record<string, unknown>[] = [];
  const wav = makePcmWav(16000, 320);
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    sentBodies.push(body);
    return new Response(new Blob([wav]), { headers: { 'Content-Type': 'audio/wav' } });
  });

  const core = createHacore();
  core.register(synthesizeSpeech, createDeepSeekTts({ apiKey: 'sk-offline' }));

  await assert.rejects(
    runHostTts(core, { confirmed: true, text: '<!-- ONLY-INVISIBLE -->' }),
    /没有可朗读的可见正文/,
  );
  assert.equal(sentBodies.length, 0);

  await runHostTts(core, { confirmed: true, text: codexSample });
  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0]?.text, '资料');
  assert.equal(sentBodies[0]?.filter_markdown, false);

  await runHostTts(core, { confirmed: true, text: sample });
  assert.equal(sentBodies.length, 2);
  const sentText = String(sentBodies[1]?.text);
  assert.equal(sentBodies[1]?.filter_markdown, false);
  assert.doesNotMatch(sentText, /SECRET-HTML-COMMENT|SECRET-HIDDEN-DIV-BLOCK|internal\.example\.invalid|cdn\.example\.invalid|NEVER-SEND-UNUSED-FOOTNOTE/);
  assert.match(sentText, /公开指南/);
  assert.match(sentText, /\[keep\]\(https:\/\/code\.example\/keep\)/);
  assert.match(sentText, /<!-- CODE-COMMENT-KEEP -->/);
});
