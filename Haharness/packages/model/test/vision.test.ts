import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { createHacore } from '@haharness/hacore';
import { createDeepSeekVision, inspectImage, ModelError } from '@haharness/model';

const samplePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('createDeepSeekVision 仅向 Flash 发送限定图片与具体问题，关闭思考且不含对话历史', async (t) => {
  const core = createHacore();
  core.register(inspectImage, createDeepSeekVision({ apiKey: 'sk-vision-secret-1234' }));
  let capturedBody: Record<string, unknown> | undefined;

  t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    const req = new Request(...args);
    assert.equal(req.url, 'https://api.deepseek.com/chat/completions');
    assert.equal(req.headers.get('authorization'), 'Bearer sk-vision-secret-1234');
    capturedBody = JSON.parse(await req.text());
    return Response.json({
      model: 'deepseek-flash',
      usage: { prompt_tokens: 180, total_tokens: 240 },
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '蓝底白字卡片，文字为 KITE 839。' } }],
    });
  });

  const out = await core.run(inspectImage, { images: [samplePng], question: '卡片的底色和文字是什么？' });
  assert.equal(out.model, 'deepseek-flash');
  assert.equal(out.text, '蓝底白字卡片，文字为 KITE 839。');
  assert.equal(out.promptTokens, 180);
  assert.equal(out.totalTokens, 240);
  assert.equal(capturedBody?.model, 'deepseek-flash');
  assert.equal(capturedBody?.stream, false);
  assert.deepEqual(capturedBody?.thinking, { type: 'disabled' });
  assert.equal('tools' in (capturedBody ?? {}), false);
  assert.equal((capturedBody?.messages as unknown[]).length, 2);
});

test('createDeepSeekVision 本地拒绝远程链接、超量图片和非法问题，错误不泄露密钥', async (t) => {
  const core = createHacore();
  core.register(inspectImage, createDeepSeekVision({ apiKey: 'sk-vision-secret-1234' }));
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'sk-vision-secret-1234' }, { status: 500 }));

  await assert.rejects(core.run(inspectImage, { images: ['https://example.com/a.png'], question: '看图' }), ModelError);
  await assert.rejects(core.run(inspectImage, { images: [], question: '看图' }), ModelError);
  await assert.rejects(core.run(inspectImage, { images: [samplePng, samplePng, samplePng, samplePng, samplePng], question: '看图' }), ModelError);
  await assert.rejects(core.run(inspectImage, { images: [samplePng], question: '   ' }), ModelError);
  assert.equal(fetchMock.mock.callCount(), 0);

  await assert.rejects(core.run(inspectImage, { images: [samplePng], question: '看图' }), (err) => {
    assert.ok(err instanceof ModelError);
    assert.equal(err.code, 'MODEL_SERVER');
    assert.doesNotMatch(inspect(err, { depth: null }), /sk-vision-secret-1234/);
    return true;
  });
});
