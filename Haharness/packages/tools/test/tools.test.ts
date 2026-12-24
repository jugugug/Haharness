import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore } from '@haharness/hacore';
import { createCatalog, defineTool, toolset, webTools, type ToolEvent } from '@haharness/tools';

const context = { core: createHacore(), signal: new AbortController().signal };
const sample = defineTool({
  id: 'text.take', title: '截取', description: '截取开头',
  effects: { network: false, writes: false },
  fields: { text: { type: 'string', maxLength: 5 }, n: { type: 'integer', minimum: 1, maximum: 4 } },
  execute({ text, n }) { return { data: text.slice(0, n), summary: '已截取' }; },
});

test('组合、分类、校验与运行时授权彼此独立', async () => {
  assert.throws(() => toolset([sample], sample), /重复/);
  let allow = true;
  const catalog = createCatalog(toolset(sample), () => allow);
  assert.equal(catalog.list('text').length, 1);
  assert.equal(catalog.has(sample.id), true);
  assert.ok(!('execute' in catalog.get(sample.id)!));
  assert.equal(catalog.list('other').length, 0);
  const run = (args: unknown) => catalog.execute(sample.id, args, context);
  for (const args of [null, [], { text: '', n: 2 }, { text: 'abc', n: 0 },
    { text: 'abc', n: 1, extra: 1 }, { text: 'aaaaaa', n: 1 }, { text: 'abc', n: '2' }]) {
    assert.equal((await run(args)).status, 'invalid');
  }
  const args = { text: 'abc', n: 2 };
  assert.deepEqual(await run(args), { status: 'success', data: 'ab', summary: '已截取' });
  allow = false;
  assert.equal((await run(args)).status, 'denied');
  const hidden = createCatalog([sample], () => allow);
  allow = true;
  assert.equal((await hidden.execute(sample.id, args, context)).status, 'unavailable');
});

test('询问授权缺省拒绝，允许后执行并按顺序报告', async () => {
  const args = { text: 'abc', n: 1 };
  const denied = createCatalog([sample], () => 'ask');
  assert.equal((await denied.execute(sample.id, args, context)).status, 'denied');
  const accepted = createCatalog([sample], () => 'ask', { approve: async () => true });
  const events: ToolEvent[] = [];
  await accepted.execute(sample.id, args, context, (e) => events.push(e));
  assert.deepEqual(events.map((e) => e.phase), ['requested', 'approval', 'started', 'completed']);
});

test('等待批准期间撤销权限，确认后也不能执行', async () => {
  let enabled = true;
  const catalog = createCatalog([sample], () => enabled ? 'ask' : 'deny', {
    approve: async () => { enabled = false; return true; },
  });
  const result = await catalog.execute(sample.id, { text: 'test', n: 1 }, context);
  assert.equal(result.status, 'denied');
});

test('可选翻页字段对模型和本地一致，阅读后续摘要不重复产生网络调用', async () => {
  let calls = 0;
  const catalog = createCatalog(webTools(async () => {
    calls++;
    return { text: '甲'.repeat(800) + '结尾', pages: [{ url: 'https://example.org', title: '来源' }], totalTokens: 7 };
  }), () => true);
  assert.deepEqual(catalog.get('web.search')!.parameters.required, ['text']);
  const execute = (args: unknown) => catalog.execute('web.search', args, context);
  assert.equal((await execute({ text: '查询', offset: -1 })).status, 'invalid');
  const first = await execute({ text: '查询' });
  assert.ok(first.status === 'success' && first.totalTokens === 7);
  const next = await execute({ text: '查询', offset: 800 });
  assert.ok(next.status === 'success' && next.totalTokens === undefined);
  assert.match(JSON.stringify(next.data), /结尾/);
  assert.equal(calls, 1);
});

test('取消等待中的授权，不运行实现', async () => {
  const stop = new AbortController();
  const catalog = createCatalog([sample], () => 'ask', { approve: async () => {
    stop.abort();
    return false;
  } });
  await assert.rejects(catalog.execute(sample.id, { text: 'abc', n: 2 },
    { ...context, signal: stop.signal }), /abort/i);
});
