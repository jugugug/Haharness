import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore } from '@haharness/hacore';
import { agentAccess, createCatalog, createDiscovery, defineTool, research, researchWorkspace,
  taskAccess, type ResearchProgress } from '@haharness/ability';

const ctx = { core: createHacore(), signal: new AbortController().signal };
test('研究工具独立校验已读来源，进度快照和记录按任务隔离', async () => {
  const updates: ResearchProgress[] = [];
  const study = researchWorkspace(() => true, s => updates.push(s));
  const next = researchWorkspace(() => true, () => {});
  const catalog = createCatalog(study.tools, () => true);
  const record = () => catalog.execute('research.record', { url: 'w1', finding: 'demo' }, ctx);
  assert.equal(updates.length, 0);
  study.started('web.read');
  assert.equal((await record()).status, 'failed');
  study.rememberPage('https://example.org/', 'example result', 'w1');
  assert.equal((await record()).status, 'success');
  assert.equal((await catalog.execute('research.verify', { id: 1, quote: 'example result' }, ctx)).status, 'success');
  assert.equal(updates[0]?.records, 0);
  assert.deepEqual(updates.at(-1), { records: 1, matched: 1, domains: 1 });
  assert.equal(next.recent().已读摘要数, 0);
});

test('拒绝、取消与确认按任务区分，预览不产生授权', async () => {
  const directory = createDiscovery(() => [research]);
  for (const outcome of [{ accepted: false, explicit: true }, { accepted: false, explicit: false },
    { accepted: true, explicit: true }]) {
    const access = taskAccess(directory, [], {
      request: async () => outcome, validateSelection() {}, blocksNetworkRequest: () => false,
    });
    access.previewContext([research.id]);
    assert.equal(access.grants.has(research.id), false);
    const catalog = createCatalog([access.request], (_, args) => access.policy(args),
      { approve: (_, args, signal) => access.approve(args.id, String(args.reason), signal) });
    const result = await catalog.execute('tools.request', { id: research.id, reason: 'test' }, ctx);
    assert.equal(result.status, outcome.accepted ? 'success' : 'denied');
    assert.equal(access.grants.has(research.id), outcome.accepted);
    assert.equal(access.askable().length, outcome.explicit ? 0 : 1);
  }
});

test('独立发现状态在修订时清空，旧回执不能带回能力', async () => {
  const item = defineTool({ id: 'demo.shelf', title: '库位', description: '读取库位',
    effects: { writes: false, network: false }, fields: {}, execute: () => ({ data: {}, summary: 'ok' }) });
  const session = agentAccess({ discovery: 'search', guides: [], abilities: createDiscovery(),
    local: [{ id: item.id, value: { create: () => item } }] }, [], () => () => true, () => []);
  const catalog = createCatalog(session.tools, t => session.visible(t) ?? false, { dynamic: true });
  assert.equal(catalog.has(item.id), false);
  await catalog.execute('agent.find', { query: '库位' }, ctx);
  assert.equal(catalog.has(item.id), true);
  session.record('agent.find', 'id');
  session.revise();
  assert.equal(catalog.has(item.id), false);
  assert.match(session.project('agent.find', 'id', '{}', undefined, false), /omitted/);
});
