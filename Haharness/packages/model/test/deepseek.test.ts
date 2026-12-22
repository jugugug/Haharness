import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { createHacore } from '@haharness/hacore';
import { createDeepSeek, generateText, ModelError } from '@haharness/model';

const messages = [
  { role: 'user' as const, content: '我叫小林。' },
  { role: 'assistant' as const, content: '你好，小林。' },
  { role: 'user' as const, content: '我叫什么？' },
];

function ask() {
  const core = createHacore();
  core.register(generateText, createDeepSeek({ apiKey: 'fake-key' }));
  return core.run(generateText, { messages });
}

function safeError(error: unknown) {
  assert.ok(error instanceof ModelError);
  assert.doesNotMatch(inspect(error, { depth: null }), /fake-key|敏感响应/);
  return true;
}

test('通过 Hacore 调用 DeepSeek，按顺序传递对话历史并读取回复', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    const request = new Request(...args);
    assert.equal(request.url, 'https://api.deepseek.com/chat/completions');
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.get('authorization'), 'Bearer fake-key');
    const body = JSON.parse(await request.text());
    assert.equal(body.model, 'deepseek-flash');
    assert.equal(body.stream, false);
    assert.deepEqual(body.thinking, { type: 'disabled' });
    assert.deepEqual(body.messages, messages);
    return Response.json({
      model: 'deepseek-flash',
      usage: { total_tokens: 25 },
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '小林' } }],
    });
  });
  const result = await ask();
  assert.equal(result.text, '小林');
  assert.equal(result.model, 'deepseek-flash');
  assert.equal(result.totalTokens, 25);
  assert.equal(mock.mock.callCount(), 1);
});

for (const status of [401, 402, 429]) {
  test(`DeepSeek 返回 ${status} 时不重试，不暴露密钥或响应正文`, async (t) => {
    const mock = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ error: { message: '敏感响应 fake-key' } }, { status }),
    );
    await assert.rejects(ask(), (error) => {
      assert.ok(error instanceof ModelError);
      assert.ok(error.message.includes(String(status)));
      if (status === 402) assert.match(error.message, /余额不足/);
      return safeError(error);
    });
    assert.equal(mock.mock.callCount(), 1);
  });
}

const malformed = {
  '无效 JSON': new Response('敏感响应'),
  '缺失选项': Response.json({ model: 'deepseek-flash', choices: [] }),
  '截断回复': Response.json({
    model: 'deepseek-flash',
    choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '一半' } }],
  }),
  '空白回复': Response.json({
    model: 'deepseek-flash',
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '   ' } }],
  }),
};
for (const [name, response] of Object.entries(malformed)) {
  test(`拒绝 DeepSeek 的${name}`, async (t) => {
    t.mock.method(globalThis, 'fetch', async () => response);
    await assert.rejects(ask(), safeError);
  });
}

test('网络异常不会通过错误链暴露密钥', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('敏感响应 fake-key');
  });
  await assert.rejects(ask(), safeError);
});

test('缺少密钥或消息时在本地拒绝，不发送请求', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.error());
  assert.throws(() => createDeepSeek({ apiKey: '  ' }), ModelError);
  const core = createHacore();
  core.register(generateText, createDeepSeek({ apiKey: 'fake-key' }));
  await assert.rejects(core.run(generateText, { messages: [] }), ModelError);
  assert.equal(mock.mock.callCount(), 0);
});
