import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore } from '@haharness/hacore';
import { createDeepSeek, generateText, ModelError } from '@haharness/model';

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
