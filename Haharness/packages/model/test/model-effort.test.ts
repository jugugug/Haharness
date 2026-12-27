import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore } from '@haharness/hacore';
import {
  createDeepSeek,
  createDeepSeekMessages,
  deepSeekModels,
  generateMessage,
  generateText,
  isEffortSupported,
  listDeepSeekModels,
  ModelError,
  reasoningEfforts,
  resolveDeepSeekModels,
} from '@haharness/model';

const base = {
  tools: [{ id: 'memory.search', description: '检索', parameters: { type: 'object' } }],
  messages: [{ role: 'user' as const, content: '你好' }],
};

test('Flash 与 Pro 覆盖四档思考强度（off/low/high/max）的实际请求体', async (t) => {
  const core = createHacore();
  core.register(generateMessage, createDeepSeekMessages({ apiKey: 'offline' }));
  const bodies: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    return Response.json({
      model: body.model,
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '收到' } }],
    });
  });

  for (const model of [deepSeekModels.flash, deepSeekModels.pro]) {
    for (const reasoningEffort of reasoningEfforts) {
      const reply = await core.run(generateMessage, { ...base, model, reasoningEffort });
      assert.equal(reply.model, model);
      const sent = bodies.at(-1)!;
      assert.equal(sent.model, model);
      if (reasoningEffort === 'off') {
        assert.deepEqual(sent.thinking, { type: 'disabled' });
        assert.equal('reasoning_effort' in sent, false);
      } else {
        assert.deepEqual(sent.thinking, { type: 'enabled' });
        assert.equal(sent.reasoning_effort, reasoningEffort);
      }
    }
  }
  assert.equal(bodies.length, 8);
});

test('Pro 开启最高强度思考时的工具往返按 WeakMap 回传 reasoning_content，不污染可见结果', async (t) => {
  const core = createHacore();
  core.register(generateMessage, createDeepSeekMessages({ apiKey: 'offline' }));
  const bodies: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    if (bodies.length === 1) {
      return Response.json({
        model: 'deepseek-v4-pro',
        choices: [{
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            reasoning_content: 'pro-max-cot',
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'memory_search', arguments: '{}' } }],
          },
        }],
      });
    }
    return Response.json({
      model: 'deepseek-v4-pro',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '结论完成' } }],
    });
  });

  let thinkingHits = 0;
  const step1 = await core.run(generateMessage, {
    ...base,
    model: 'deepseek-v4-pro',
    reasoningEffort: 'max',
    onThinking: () => thinkingHits++,
  });
  assert.equal(thinkingHits, 1);
  assert.doesNotMatch(JSON.stringify(step1), /pro-max-cot/);

  const step2 = await core.run(generateMessage, {
    ...base,
    model: 'deepseek-v4-pro',
    reasoningEffort: 'max',
    messages: [
      ...base.messages,
      { role: 'assistant', content: '', toolCalls: step1.toolCalls! },
      { role: 'tool', callId: 'c1', content: '{"ok":true}' },
    ],
  });
  assert.equal(step2.text, '结论完成');
  assert.equal(bodies[0]?.model, 'deepseek-v4-pro');
  assert.equal(bodies[0]?.reasoning_effort, 'max');
  assert.equal(bodies[1]?.model, 'deepseek-v4-pro');
  assert.equal(bodies[1]?.reasoning_effort, 'max');
  assert.match(JSON.stringify(bodies[1]?.messages), /pro-max-cot/);
});

test('纯文本 generateText 支持显式指定模型，无效模型或矛盾思考组合在本地拒绝不发请求', async (t) => {
  const core = createHacore();
  core.register(generateText, createDeepSeek({ apiKey: 'offline' }));
  core.register(generateMessage, createDeepSeekMessages({ apiKey: 'offline' }));
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    return Response.json({
      model: body.model,
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
    });
  });

  const textReply = await core.run(generateText, { model: 'deepseek-v4-pro', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(textReply.model, 'deepseek-v4-pro');
  assert.equal(fetchMock.mock.callCount(), 1);

  await assert.rejects(
    core.run(generateMessage, { ...base, model: 'bad model' }),
    ModelError,
  );
  await assert.rejects(
    core.run(generateMessage, { ...base, reasoningEffort: 'ultra' as never }),
    ModelError,
  );
  await assert.rejects(
    core.run(generateMessage, { ...base, thinking: false, reasoningEffort: 'high' }),
    ModelError,
  );
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('resolveDeepSeekModels 保守收敛产品模型，不自动纳入接口新增未知模型，并识别缺席模型为不可用', () => {
  const unverified = resolveDeepSeekModels(undefined);
  assert.deepEqual(unverified.map((m) => [m.id, m.available, m.verified, m.supportsImage]), [
    ['deepseek-flash', true, false, true],
    ['deepseek-v4-pro', true, false, false],
  ]);

  const partial = resolveDeepSeekModels([
    { id: 'deepseek-flash', inputModalities: ['text', 'image'] },
    { id: 'deepseek-future-preview', inputModalities: ['text'] },
  ]);
  assert.deepEqual(partial.map((m) => [m.id, m.available, m.verified]), [
    ['deepseek-flash', true, true],
    ['deepseek-v4-pro', false, true],
  ]);

  const proWithVision = resolveDeepSeekModels([
    { id: 'deepseek-flash', inputModalities: ['text', 'image'] },
    { id: 'deepseek-v4-pro', inputModalities: ['text', 'image'], contextWindow: 1_000_000 },
  ]);
  assert.equal(proWithVision.find((m) => m.id === 'deepseek-v4-pro')?.supportsImage, true);
  assert.equal(proWithVision.find((m) => m.id === 'deepseek-v4-pro')?.contextWindow, 1_000_000);
});

test('listDeepSeekModels 与 resolveDeepSeekModels 解析 effort.supported_levels，缺失时回退静态规格', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    object: 'list',
    data: [
      {
        id: 'deepseek-flash',
        name: 'DeepSeek Flash',
        input_modalities: ['text', 'image'],
        effort: { supported_levels: ['low', 'high', 'unknown_future'], default_level: 'high' },
      },
      {
        id: 'deepseek-v4-pro',
        name: 'DeepSeek Pro',
        input_modalities: ['text'],
        effort: { supported_levels: [] },
      },
    ],
  }));

  const listed = await listDeepSeekModels({ apiKey: 'sk-test' });
  assert.deepEqual(listed[0]?.effort, { supportedLevels: ['low', 'high', 'unknown_future'], defaultLevel: 'high' });
  assert.deepEqual(listed[1]?.effort, { supportedLevels: [] });

  const resolved = resolveDeepSeekModels(listed);
  const flash = resolved.find((m) => m.id === 'deepseek-flash')!;
  const pro = resolved.find((m) => m.id === 'deepseek-v4-pro')!;
  assert.equal(flash.effortVerified, true);
  assert.deepEqual(flash.efforts, ['off', 'low', 'high']);
  assert.equal(flash.defaultEffort, 'high');
  assert.equal(isEffortSupported(flash, 'high'), true);
  assert.equal(isEffortSupported(flash, 'max'), false);

  assert.equal(pro.effortVerified, true);
  assert.deepEqual(pro.efforts, ['off']);
  assert.equal(isEffortSupported(pro, 'low'), false);
  assert.equal(isEffortSupported(pro, 'off'), true);

  // 元数据不含 effort 时保守回退静态四档规格
  const fallback = resolveDeepSeekModels([{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }]);
  assert.equal(fallback[0]?.effortVerified, false);
  assert.deepEqual(fallback[0]?.efforts, ['off', 'low', 'high', 'max']);
});
