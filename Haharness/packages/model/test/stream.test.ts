import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createHacore } from '@haharness/hacore';
import { createDeepSeek, createDeepSeekMessages, generateMessage, generateText, ModelError, type ReasoningEffort } from '@haharness/model';

function generate(onDelta: (part: string) => void, signal = new AbortController().signal) {
  const core = createHacore();
  core.register(generateText, createDeepSeek({ apiKey: 'offline-test' }));
  return core.run(generateText, { messages: [{ role: 'user', content: '你好' }], onDelta, signal });
}

const encode = (value: string) => new TextEncoder().encode(value);
function event(content: string, finish: string | null = null) {
  const choices = [{ delta: { content }, finish_reason: finish }];
  return 'data: ' + JSON.stringify({ model: 'deepseek-flash', choices }) + '\r\n\r\n';
}

function deltaEvent(delta: Record<string, unknown>, finish: string | null = null, model = 'deepseek-v4-pro') {
  return 'data: ' + JSON.stringify({ model, choices: [{ delta, finish_reason: finish }] }) + '\r\n\r\n';
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

function createStreamingMessage(
  t: TestContext,
  effort: ReasoningEffort,
  options: { signal?: AbortSignal; tools?: { id: string; description: string; parameters: Record<string, unknown> }[] } = {},
) {
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const writer = stream.writable.getWriter();
  const received: string[] = [];
  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls++;
    return new Response(stream.readable);
  });
  const core = createHacore();
  core.register(generateMessage, createDeepSeekMessages({ apiKey: 'offline-test' }));
  const pending = core.run(generateMessage, {
    model: 'deepseek-v4-pro',
    messages: [{ role: 'user', content: '分析长问题' }],
    tools: options.tools ?? [],
    thinking: effort !== 'off',
    reasoningEffort: effort,
    onDelta: (part) => received.push(part),
    ...(options.signal && { signal: options.signal }),
  });
  return {
    pending,
    received,
    get fetchCalls() { return fetchCalls; },
    async push(chunk: string) {
      await writer.write(encode(chunk));
      await flushMicrotasks();
    },
    async close() {
      await writer.close().catch(() => {});
      await flushMicrotasks();
    },
  };
}

test('真正分段交付，兼容 UTF-8 拆包、心跳、CRLF、合并事件和独立用量帧', async (t) => {
  const first = Promise.withResolvers<void>();
  const received: string[] = [];
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const writer = stream.writable.getWriter();
  const mock = t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.equal(body.stream, true);
    assert.deepEqual(Object.keys(body).sort(), ['messages', 'model', 'stream', 'thinking']);
    return new Response(stream.readable);
  });
  const result = generate((part) => {
    received.push(part);
    first.resolve();
  });
  for (const byte of encode(': keep-alive\r\n\r\n' + event('你'))) {
    await writer.write(Uint8Array.of(byte));
  }
  await first.promise;
  assert.deepEqual(received, ['你']);
  await writer.write(encode(event('好') + event('', 'stop') +
    'data: {"choices":[],"usage":{"total_tokens":21}}\n\ndata: [DONE]\n\n'));
  assert.deepEqual(await result, { text: '你好', model: 'deepseek-flash', totalTokens: 21 });
  assert.deepEqual(received, ['你', '好']);
  assert.equal(mock.mock.callCount(), 1);
});

for (const [name, body] of [
  ['缺少结束帧', event('半段', 'stop')],
  ['提前结束', event('半段') + 'data: [DONE]\n\n'],
  ['响应截断', event('半段', 'length') + 'data: [DONE]\n\n'],
  ['格式错误', 'data: secret-data\n\n'],
] as const) {
  test('流式请求拒绝不完整回复：' + name, async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response(body));
    await assert.rejects(generate(() => {}), (error) =>
      error instanceof ModelError && !error.message.includes('secret-data'));
  });
}

test('停止信号到达底层请求，不会重新发送', async (t) => {
  const controller = new AbortController();
  const mock = t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) =>
    new Response(new ReadableStream({
      start(stream) {
        stream.enqueue(encode(event('正在回答')));
        init.signal?.addEventListener('abort', () => stream.error(new Error('cancel')));
      },
    })),
  );
  await assert.rejects(generate(() => controller.abort(), controller.signal), /已停止/);
  assert.equal(mock.mock.callCount(), 1);
});

for (const effort of ['high', 'max'] as const) {
  test(`CHAT-020: ${effort} 思考档流式持续产生有效推理与正文超过 180 秒仍可完成`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const run = createStreamingMessage(t, effort);
    await flushMicrotasks();

    t.mock.timers.tick(100_000);
    await run.push(deltaEvent({ reasoning_content: '第一步推理' }));
    t.mock.timers.tick(100_000);
    await run.push(deltaEvent({ reasoning_content: '第二步推理' }));
    t.mock.timers.tick(100_000);
    await run.push(deltaEvent({ content: '最终结论' }));
    t.mock.timers.tick(50_000);
    await run.push(deltaEvent({}, 'stop') + 'data: [DONE]\r\n\r\n');

    const res = await run.pending;
    assert.equal(res.text, '最终结论');
    assert.deepEqual(run.received, ['最终结论']);
  });
}

test('CHAT-020: max 思考档工具调用增量持续推进超过 180 秒可完成', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const run = createStreamingMessage(t, 'max', {
    tools: [{ id: 'web.search', description: 'search', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }],
  });
  await flushMicrotasks();

  t.mock.timers.tick(100_000);
  await run.push(deltaEvent({ reasoning_content: '准备查证' }));
  t.mock.timers.tick(100_000);
  await run.push(deltaEvent({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'web_search', arguments: '' } }] }));
  t.mock.timers.tick(100_000);
  await run.push(deltaEvent({ tool_calls: [{ index: 0, function: { arguments: '{"text":"公开规范"}' } }] }));
  t.mock.timers.tick(60_000);
  await run.push(deltaEvent({}, 'tool_calls') + 'data: [DONE]\r\n\r\n');

  const res = await run.pending;
  assert.deepEqual(res.toolCalls, [{ id: 'call_1', name: 'web.search', arguments: '{"text":"公开规范"}' }]);
});

test('CHAT-020: high/max 停滞或仅收到保活与空包时，连续 180 秒无有效进展仍判超时', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const run = createStreamingMessage(t, 'max');
  await flushMicrotasks();

  // 第 50 秒有一次有效推理，超时线刷新至第 230 秒
  t.mock.timers.tick(50_000);
  await run.push(deltaEvent({ reasoning_content: '阶段一推导' }));

  // 之后只发保活注释、空 choices、空 delta、纯空白与空 tool_calls 占位，均不得刷新超时
  t.mock.timers.tick(60_000); // t=110s
  await run.push(': keep-alive\r\n\r\n' + 'data: {"choices":[]}\r\n\r\n');
  t.mock.timers.tick(50_000); // t=160s
  await run.push(
    deltaEvent({}) +
    deltaEvent({ content: '' }) +
    deltaEvent({ content: '   \n' }) +
    deltaEvent({ reasoning_content: '  ' }),
  );
  t.mock.timers.tick(40_000); // t=200s
  await run.push(
    deltaEvent({ tool_calls: [] }) +
    deltaEvent({ tool_calls: [{ index: 0, type: 'function', function: { name: '', arguments: '' } }] }),
  );

  // 第 229.999 秒尚未超时
  let settled = false;
  void run.pending.then(() => { settled = true; }, () => { settled = true; });
  t.mock.timers.tick(29_999);
  await flushMicrotasks();
  assert.equal(settled, false);

  // 第 230 秒（距上次有效进展满 180 秒）立即超时
  t.mock.timers.tick(1);
  await assert.rejects(run.pending, (err: unknown) => err instanceof ModelError && err.code === 'MODEL_TIMEOUT');
});

for (const effort of ['off', 'low'] as const) {
  test(`CHAT-020: ${effort} 思考档保持 180 秒总超时，持续输出不续期`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const run = createStreamingMessage(t, effort);
    await flushMicrotasks();

    t.mock.timers.tick(60_000);
    await run.push(deltaEvent({ content: '第一段' }));
    t.mock.timers.tick(60_000);
    await run.push(deltaEvent({ content: '第二段' }));
    t.mock.timers.tick(60_000); // 合计 180 秒
    await assert.rejects(run.pending, (err: unknown) => err instanceof ModelError && err.code === 'MODEL_TIMEOUT');
  });
}

test('CHAT-020: 高强度思考流式超过 180 秒后，用户停止仍立即生效且不报超时', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stop = new AbortController();
  const run = createStreamingMessage(t, 'max', { signal: stop.signal });
  await flushMicrotasks();

  t.mock.timers.tick(100_000);
  await run.push(deltaEvent({ reasoning_content: '第一段推导' }));
  t.mock.timers.tick(100_000);
  await run.push(deltaEvent({ content: '正在作答' }));
  t.mock.timers.tick(20_000);
  stop.abort();
  await assert.rejects(run.pending, (err: unknown) =>
    err instanceof ModelError && err.code === 'MODEL_NETWORK' && err.message.includes('已停止'));
  assert.equal(run.fetchCalls, 1);
});

test('CHAT-020: 流式解析异常或提前结束时立即取消底层流并释放锁，清理失败或挂起不阻塞也不掩盖原错误', async (t) => {
  // 1. 解析异常 + cancel 抛错 / 挂起：均立即触发 cancel、释放锁、不阻塞、不覆盖原始 ModelError
  for (const mode of ['rejecting', 'hanging'] as const) {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encode('data: {"bad":true}\r\n\r\n'));
      },
      cancel() {
        cancelled = true;
        return mode === 'rejecting' ? Promise.reject(new Error('cancel-failed')) : new Promise(() => {});
      },
    });
    t.mock.method(globalThis, 'fetch', async () => new Response(body));
    const core = createHacore();
    core.register(generateMessage, createDeepSeekMessages({ apiKey: 'offline-test' }));
    await assert.rejects(
      core.run(generateMessage, {
        model: 'deepseek-v4-pro',
        messages: [{ role: 'user', content: '测试异常清理' }],
        tools: [],
        thinking: true,
        reasoningEffort: 'max',
        onDelta: () => {},
      }),
      (err: unknown) => err instanceof ModelError && err.message.includes('无效的流式数据'),
    );
    assert.equal(cancelled, true, `${mode} 模式下解析异常后必须立即取消底层流`);
    assert.equal(body.locked, false, `${mode} 模式下必须释放 reader 锁`);
  }

  // 2. 收到 [DONE] 提前退出时（服务端尚未关闭流）同样立即取消底层流并释放锁
  let doneCancelled = false;
  const openBody = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encode(deltaEvent({ content: '已完成' }) + deltaEvent({}, 'stop') + 'data: [DONE]\r\n\r\n'));
    },
    cancel() {
      doneCancelled = true;
    },
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(openBody));
  const core = createHacore();
  core.register(generateMessage, createDeepSeekMessages({ apiKey: 'offline-test' }));
  const ok = await core.run(generateMessage, {
    model: 'deepseek-v4-pro',
    messages: [{ role: 'user', content: '测试提前完成清理' }],
    tools: [],
    thinking: true,
    reasoningEffort: 'max',
    onDelta: () => {},
  });
  assert.equal(ok.text, '已完成');
  assert.equal(doneCancelled, true);
  assert.equal(openBody.locked, false);
});
