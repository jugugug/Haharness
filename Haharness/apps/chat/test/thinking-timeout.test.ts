import assert from 'node:assert/strict';
import http from 'node:http';
import { test, type TestContext } from 'node:test';
import { assemble, type Runtime } from '@haharness/hacore';
import { installContext } from '@haharness/context';
import { boundedLoop, runLoop } from '@haharness/loop';
import {
  createDeepSeekMessages,
  generateMessage,
  lookupWeb,
  searchImages,
} from '@haharness/model';
import { Conversations, chatSources } from '@haharness/chat/conversations';

const noop = () => {};
const encode = (value: string) => new TextEncoder().encode(value);

function sseDelta(delta: Record<string, unknown>, finish: string | null = null, model = 'deepseek-v4-pro') {
  return 'data: ' + JSON.stringify({ model, choices: [{ delta, finish_reason: finish }] }) + '\r\n\r\n';
}

interface StreamController {
  readonly callNo: number;
  readonly body: Record<string, unknown>;
  readonly signal: AbortSignal | undefined;
  push(chunk: string): Promise<void>;
  finishText(text: string, model?: string): Promise<void>;
  finishToolCall(id: string, name: string, args: Record<string, unknown>, model?: string): Promise<void>;
}

function setupVirtualChat(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let virtualNow = 0;
  const perfMock = t.mock.method(performance, 'now', () => virtualNow);
  t.after(() => perfMock.mock.restore());

  async function flush(rounds = 10) {
    for (let i = 0; i < rounds; i++) await Promise.resolve();
  }

  async function advance(ms: number) {
    virtualNow += ms;
    t.mock.timers.tick(ms);
    await flush();
  }

  const queue: StreamController[] = [];
  const waiters: ((ctrl: StreamController) => void)[] = [];
  let fetchCount = 0;

  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    fetchCount++;
    const callNo = fetchCount;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const stream = new TransformStream<Uint8Array, Uint8Array>();
    const writer = stream.writable.getWriter();
    const model = typeof body.model === 'string' ? body.model : 'deepseek-v4-pro';
    const ctrl: StreamController = {
      callNo,
      body,
      signal: init?.signal ?? undefined,
      async push(chunk: string) {
        if (init?.signal?.aborted) return;
        await writer.write(encode(chunk)).catch(() => {});
        await flush();
      },
      async finishText(text: string, m = model) {
        await ctrl.push(sseDelta({ content: text }, null, m) + sseDelta({}, 'stop', m) + 'data: [DONE]\r\n\r\n');
        await writer.close().catch(() => {});
        await flush();
      },
      async finishToolCall(id: string, name: string, args: Record<string, unknown>, m = model) {
        const wire = name.replaceAll('.', '_');
        await ctrl.push(
          sseDelta({ tool_calls: [{ index: 0, id, type: 'function', function: { name: wire, arguments: JSON.stringify(args) } }] }, null, m) +
          sseDelta({}, 'tool_calls', m) +
          'data: [DONE]\r\n\r\n',
        );
        await writer.close().catch(() => {});
        await flush();
      },
    };
    const waiter = waiters.shift();
    if (waiter) waiter(ctrl);
    else queue.push(ctrl);
    return new Response(stream.readable);
  });

  const runtime: Runtime = assemble([...chatSources, {
    id: 'chat-020-virtual',
    install(host) {
      installContext(host, {
        estimated: true,
        count: ({ parts }: { parts: readonly string[] }) =>
          parts.reduce((n, text) => n + 10 + Math.ceil(Buffer.byteLength(text) / 2), 0),
      });
      host.register(runLoop, boundedLoop);
      host.register(generateMessage, createDeepSeekMessages({ apiKey: 'sk-virtual-test' }));
      host.register(lookupWeb, async (req) => ({
        model: 'deepseek-search',
        text: `公开搜索摘要：${req.text}`,
        pages: [{ url: 'https://docs.example.org/spec', title: '公开规范文档' }],
      }));
      host.register(searchImages, async () => ({ kind: 'text_to_image' as const, results: [] }));
    },
  }]);

  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());

  async function nextStream(): Promise<StreamController> {
    await flush();
    if (queue.length) return queue.shift()!;
    return new Promise<StreamController>((resolve) => waiters.push(resolve));
  }

  return { db, advance, flush, nextStream, get fetchCount() { return fetchCount; } };
}

test('CHAT-020: 高、最高思考档普通联网两次推理合计超过 180 秒均可正常完成（覆盖原 100s+81s 复现）', async (t) => {
  const { db, advance, nextStream } = setupVirtualChat(t);

  for (const [model, effort, firstMs, secondMs] of [
    ['deepseek-v4-pro', 'max', 100_000, 81_000],
    ['deepseek-flash', 'high', 120_000, 140_000],
  ] as const) {
    const askP = db.ask(`multi-${effort}`, {
      type: 'send',
      model,
      thinkingEffort: effort,
      web: true,
      question: '请上网核实公开规范',
    }, noop, noop);

    const s1 = await nextStream();
    await advance(firstMs);
    await s1.push(sseDelta({ reasoning_content: '分析检索关键词' }, null, model));
    await s1.finishToolCall(`ws-${effort}`, 'web.search', { text: '公开规范' }, model);

    const s2 = await nextStream();
    await advance(secondMs);
    await s2.push(sseDelta({ reasoning_content: '综合结果' }, null, model));
    await s2.finishText(`核实完成（${effort}）`, model);

    const res = await askP;
    const reply = res.thread.messages.at(-1)!;
    assert.equal(reply.status, 'complete', `${model}/${effort} 应正常完成`);
    assert.equal(reply.content, `核实完成（${effort}）`);
  }
});

test('CHAT-020: 最高思考档单次持续有效输出超过 180 秒可完成，但持续输出超过 600 秒仍触发单次要求上限', async (t) => {
  const { db, advance, nextStream } = setupVirtualChat(t);

  // 1. 单次推理 340 秒持续输出有效推理与正文 -> 成功
  const okP = db.ask('long-single-ok', {
    type: 'send',
    model: 'deepseek-v4-pro',
    thinkingEffort: 'max',
    question: '请做深入推导',
  }, noop, noop);
  const s1 = await nextStream();
  await advance(100_000);
  await s1.push(sseDelta({ reasoning_content: '阶段一推导' }));
  await advance(100_000);
  await s1.push(sseDelta({ reasoning_content: '阶段二推导' }));
  await advance(100_000);
  await s1.push(sseDelta({ content: '结论前半段，' }));
  await advance(40_000);
  await s1.finishText('结论后半段。');
  const okRes = await okP;
  assert.equal(okRes.thread.messages.at(-1)!.status, 'complete');
  assert.equal(okRes.thread.messages.at(-1)!.content, '结论前半段，结论后半段。');

  // 2. 单次持续有效输出达到 600 秒 -> 有效进展不延长单次要求 600 秒上限
  const capP = db.ask('long-single-cap', {
    type: 'send',
    model: 'deepseek-v4-pro',
    thinkingEffort: 'max',
    question: '持续输出直至单次上限',
  }, noop, noop);
  const s2 = await nextStream();
  for (let i = 0; i < 5; i++) {
    await advance(100_000);
    await s2.push(sseDelta({ content: `第${i + 1}段。` }));
  }
  await advance(99_999);
  assert.equal(s2.signal?.aborted, false, '第 599.999 秒不应提前超时');
  await advance(1); // 满 600 秒
  const capRes = await capP;
  const capReply = capRes.thread.messages.at(-1)!;
  assert.equal(capReply.status, 'error');
  assert.match(capReply.error ?? '', /当前要求执行超时/);
});

test('CHAT-020: 仅保活/停滞触发 180 秒流超时，自动恢复不重置已用 600 秒要求预算；用户停止立即生效', async (t) => {
  const { db, advance, nextStream } = setupVirtualChat(t);

  // 1. 首次请求第 10s 有进展后仅发保活 -> 第 190s 触发流超时 -> 自动重试一次但不重置 600s 要求时钟
  const retryP = db.ask('stall-retry-budget', {
    type: 'send',
    model: 'deepseek-v4-pro',
    thinkingEffort: 'max',
    question: '停滞后自动恢复预算核验',
  }, noop, noop);
  const r1 = await nextStream();
  await advance(10_000);
  await r1.push(sseDelta({ reasoning_content: '启动思考' }));
  await advance(90_000); // t=100s
  await r1.push(': keep-alive\r\n\r\n' + sseDelta({ content: '' }));
  await advance(90_000); // t=190s -> 连续 180s 无进展，r1 报 MODEL_TIMEOUT，Loop 触发自动重试 r2

  const r2 = await nextStream();
  // r2 若能重置 600s 则还能跑 600s；实际只剩 410s（至 t=600s）
  for (let i = 0; i < 4; i++) {
    await advance(100_000); // t=290, 390, 490, 590
    await r2.push(sseDelta({ content: `重试片段${i + 1}` }));
  }
  await advance(9_999); // t=599.999s
  assert.equal(r2.signal?.aborted, false);
  await advance(1); // t=600s -> 命中原 600s 要求上限
  const retryRes = await retryP;
  assert.equal(retryRes.thread.messages.at(-1)!.status, 'error');
  assert.match(retryRes.thread.messages.at(-1)!.error ?? '', /当前要求执行超时/);

  // 2. 用户主动停止在高强度长流中立即生效
  const stopP = db.ask('user-stop-fast', {
    type: 'send',
    model: 'deepseek-v4-pro',
    thinkingEffort: 'max',
    question: '运行中主动停止',
  }, noop, noop);
  const sStop = await nextStream();
  await advance(100_000);
  await sStop.push(sseDelta({ reasoning_content: '思考中' }));
  await advance(100_000);
  await sStop.push(sseDelta({ content: '已生成半段' }));
  await advance(20_000);
  db.stop('user-stop-fast');
  const stopRes = await stopP;
  const stopReply = stopRes.thread.messages.at(-1)!;
  assert.equal(stopReply.status, 'stopped');
  assert.equal(stopReply.content, '已生成半段');
});

test('CHAT-020: 运行中追加只刷新 600 秒当前要求时限，持续输出仍受 900 秒任务累计硬上限约束', async (t) => {
  const { db, advance, nextStream } = setupVirtualChat(t);
  let runId = '';
  const askP = db.ask('revise-hard-cap', {
    type: 'send',
    model: 'deepseek-v4-pro',
    thinkingEffort: 'max',
    question: '初始长问题',
  }, (thread) => {
    runId = thread.messages.at(-1)?.run?.id ?? runId;
  }, noop);

  const r0 = await nextStream();
  for (let i = 0; i < 5; i++) {
    await advance(100_000); // t=100..500s
    await r0.push(sseDelta({ content: `初稿${i + 1}` }));
  }
  assert.ok(runId);

  // t=500s 时运行中追加：刷新当前要求 600s 计时，但不延长任务总计 900s 上限
  db.control('revise-hard-cap', runId, { type: 'supplement', text: '补充新约束，继续展开' });
  const r1 = await nextStream();
  // 跑过 t=600s（证明当前要求 600s 已刷新）直至 t=899.999s
  for (let i = 0; i < 3; i++) {
    await advance(100_000); // t=600, 700, 800s
    await r1.push(sseDelta({ content: `续写${i + 1}` }));
  }
  await advance(99_999); // t=899.999s
  assert.equal(r1.signal?.aborted, false, '追加后越过 600s 应继续运行直至 900s 任务硬上限');
  await advance(1); // t=900s -> 命中 900s 任务总上限
  const res = await askP;
  const reply = res.thread.messages.at(-1)!;
  assert.equal(reply.status, 'error');
  assert.match(reply.error ?? '', /本轮运行超时/);
});

test('CHAT-020: 等待授权不消耗 600 秒要求或 900 秒任务时钟，批准后可继续完成', async (t) => {
  const { db, advance, flush, nextStream } = setupVirtualChat(t);
  // 关闭自动了解使 memory.save 必须进入用户确认等待
  db.change(db.notebook().revision, { type: 'options', key: 'learn', value: false });

  let approvalTicket = '';
  let runId = '';
  const askP = db.ask('approval-freeze', {
    type: 'send',
    model: 'deepseek-v4-pro',
    thinkingEffort: 'max',
    question: '请记住我偏好简洁回复，然后回答',
  }, (thread) => {
    const reply = thread.messages.at(-1);
    runId = reply?.run?.id ?? runId;
    const ap = reply?.run?.approval;
    if (ap && 'ticket' in ap) approvalTicket = ap.ticket;
  }, noop);

  const s1 = await nextStream();
  await advance(100_000);
  await s1.push(sseDelta({ reasoning_content: '准备保存偏好' }));
  await advance(100_000);
  await s1.push(sseDelta({ reasoning_content: '确认参数' }));
  await advance(100_000); // 有效工作已消耗 300s
  await s1.finishToolCall('ms-1', 'memory.save', { text: '星河项目下周发布', category: 'project' });

  await flush(20);
  assert.ok(approvalTicket && runId, '应进入用户确认等待态');

  // 挂起等待授权 1,000 秒（超过 600s 与 900s）：不得消耗时钟
  await advance(1_000_000);
  db.control('approval-freeze', runId, { type: 'approve', ticket: approvalTicket });

  const s2 = await nextStream();
  await advance(100_000);
  await s2.push(sseDelta({ reasoning_content: '已获准写入，组织回答' }));
  await advance(150_000); // 有效工作合计 300 + 250 = 550s < 600s
  await s2.finishText('已记住你的偏好。');

  const res = await askP;
  assert.equal(res.thread.messages.at(-1)!.status, 'complete');
  assert.equal(res.thread.messages.at(-1)!.content, '已记住你的偏好。');
});

test('CHAT-020: 关闭与低思考档保持原 180 秒上限；深度研究保持独立 1200 秒预算无回归', async (t) => {
  const { db, advance, nextStream } = setupVirtualChat(t);

  // 1. 关闭与低档：100s + 搜索 + 81s = 181s -> 仍在 180s 超时
  for (const effort of ['off', 'low'] as const) {
    const askP = db.ask(`keep-180-${effort}`, {
      type: 'send',
      model: 'deepseek-v4-pro',
      thinkingEffort: effort,
      web: true,
      question: '检查原有时限',
    }, noop, noop);
    const s1 = await nextStream();
    await advance(100_000);
    if (effort !== 'off') await s1.push(sseDelta({ reasoning_content: '思考' }));
    await s1.finishToolCall(`ws-${effort}`, 'web.search', { text: '公开规范' });

    const s2 = await nextStream();
    await advance(81_000);
    assert.equal(s2.signal?.aborted, true, `${effort} 档超过 180 秒应中断`);
    const res = await askP;
    assert.equal(res.thread.messages.at(-1)!.status, 'error');
    assert.match(res.thread.messages.at(-1)!.error ?? '', /当前要求执行超时/);
  }

  // 2. 深度研究（@深度研究 + max）：超过普通 600 秒上限（如 700 秒）仍在 1200 秒研究预算内完成
  const resP = db.ask('deep-research-1200', {
    type: 'send',
    model: 'deepseek-v4-pro',
    thinkingEffort: 'max',
    question: '@深度研究 核实长期技术规范',
    mentions: [{ id: 'deep_research', offset: 0 }],
  }, noop, noop);
  const d1 = await nextStream();
  for (let i = 0; i < 4; i++) {
    await advance(100_000); // 400s
    await d1.push(sseDelta({ reasoning_content: `研究阶段${i + 1}` }));
  }
  await d1.finishToolCall('dr-ws', 'web.search', { text: '长期技术规范' });

  const d2 = await nextStream();
  for (let i = 0; i < 3; i++) {
    await advance(100_000); // 累计 700s > 普通 600s，< 研究 1200s
    await d2.push(sseDelta({ reasoning_content: `核对来源${i + 1}` }));
  }
  await d2.finishText('深度研究完成。');

  const drRes = await resP;
  assert.equal(drRes.thread.messages.at(-1)!.status, 'complete');
  assert.equal(drRes.thread.messages.at(-1)!.content, '深度研究完成。');
});

test('CHAT-020: 本地模拟 HTTP 服务流式异常触发自动重试时，首次旧连接在重试期间立即关闭', async (t) => {
  let reqCount = 0;
  let req1Closed = false;
  const req1ClosedGate = Promise.withResolvers<void>();
  let req1Timer: ReturnType<typeof setInterval> | undefined;
  let req1Res: http.ServerResponse | undefined;

  const server = http.createServer((req, res) => {
    reqCount++;
    const n = reqCount;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    if (n === 1) {
      req1Res = res;
      res.write('data: {malformed-json\r\n\r\n');
      req.on('close', () => {
        req1Closed = true;
        clearInterval(req1Timer);
        req1ClosedGate.resolve();
      });
      req1Timer = setInterval(() => {
        if (req1Closed || res.destroyed) { clearInterval(req1Timer); return; }
        res.write(': keep-alive\r\n\r\n');
      }, 20);
      req1Timer.unref();
      return;
    }
    // 只有旧连接在第二次请求完成前真正关闭，重试请求才正常返回；旧回归会卡在此处直至超时失败。
    void Promise.race([
      req1ClosedGate.promise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3_000)),
    ]).then((closedInTime) => {
      const content = closedInTime ? '重试成功且旧连接已及时关闭' : '旧连接未及时关闭';
      res.write(
        sseDelta({ content }) +
        sseDelta({}, 'stop') +
        'data: [DONE]\r\n\r\n',
      );
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  t.after(() => {
    clearInterval(req1Timer);
    req1Res?.destroy();
    server.close();
  });

  const realFetch = globalThis.fetch.bind(globalThis);
  t.mock.method(globalThis, 'fetch', (input: unknown, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    return realFetch(raw.replace('https://api.deepseek.com', baseUrl), init);
  });

  const runtime: Runtime = assemble([...chatSources, {
    id: 'chat-020-http-cleanup',
    install(host) {
      installContext(host, {
        estimated: true,
        count: ({ parts }: { parts: readonly string[] }) =>
          parts.reduce((n, text) => n + 10 + Math.ceil(Buffer.byteLength(text) / 2), 0),
      });
      host.register(runLoop, boundedLoop);
      host.register(generateMessage, createDeepSeekMessages({ apiKey: 'sk-local-http-test' }));
    },
  }]);

  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());

  const out = await db.ask('http-sse-cleanup', {
    type: 'send',
    model: 'deepseek-v4-pro',
    thinkingEffort: 'max',
    question: '验证异常流重试立即关闭旧连接',
  }, noop, noop);
  const reply = out.thread.messages.at(-1)!;
  assert.equal(reqCount, 2);
  assert.equal(req1Closed, true);
  assert.equal(reply.status, 'complete');
  assert.equal(reply.content, '重试成功且旧连接已及时关闭');
});
