import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assemble, type Source } from '@haharness/hacore';
import { abilityPoint } from '@haharness/ability';
import { boundedLoop, runLoop } from '@haharness/loop';
import { generateMessage, lookupWeb, type MessageInput } from '@haharness/model';
import { Conversations, chatSources } from '@haharness/chat/conversations';

const noop = () => {};
const direct = ['memory.search', 'memory.read', 'memory.save', 'memory.update', 'memory.forget',
  'recall.search', 'recall.read', 'task.manage'];
const web = ['web.search', 'web.read'];

function fixture(network: boolean, sources: readonly Source[] = chatSources) {
  const requests: MessageInput[] = [];
  let loads = 0;
  const runtime = assemble([...sources, { id: 'test', install({ register }) {
    register(runLoop, boundedLoop);
    if (network) register(lookupWeb, { load() { loads++; throw new Error('不应加载网页实现'); } });
    register(generateMessage, input => {
      requests.push(input);
      return { model: 'mock', text: '完成' };
    });
  } }]);
  return { db: new Conversations(':memory:', () => runtime), requests, loads: () => loads };
}

test('声明装配顺序不影响提及、原有工具顺序、参数和申请说明。查询与介绍均不加载网页实现', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 27) });
  const cases = [
    { question: '你好' },
    { question: '介绍 @Task', mentions: [{ id: 'manage.task', offset: 3 }] },
    { question: '公开资料', web: true },
    { question: '@深度研究', mentions: [{ id: 'deep_research', offset: 0 }] },
  ];
  const samples = [];
  for (const sources of [chatSources, [...chatSources].reverse()]) {
    const { db, requests, loads } = fixture(true, sources);
    t.after(() => db.close());
    assert.deepEqual(db.choices().map(c => c.id), ['deep_research', 'manage.task']);
    for (const [i, action] of cases.entries()) {
      const result = await db.ask('t' + i, { type: 'send', ...action }, noop, noop);
      assert.equal(result.thread.messages.at(-1)?.status, 'complete');
    }
    assert.deepEqual(requests.map(r => r.tools.map(t => t.id)), [
      [...direct, 'tools.request', 'agent.find'], [...direct, 'tools.request', 'agent.find'],
      [...direct, ...web, 'tools.request', 'agent.find'],
      [...direct, ...web, 'research.sources', 'research.record', 'research.verify', 'research.list', 'agent.find'],
    ]);
    assert.equal(loads(), 0);
    samples.push(requests.map(({ tools, messages }) => ({ tools, system: messages[0]?.content })));
  }
  assert.deepEqual(samples[0], samples[1]);
});

test('缺少网页实现时隐藏研究与申请，拒绝失效的提及或联网要求，普通工具仍可用', async t => {
  const { db, requests } = fixture(false);
  t.after(() => db.close());
  assert.deepEqual(db.choices().map(c => c.id), ['manage.task']);
  await assert.rejects(db.ask('a', { type: 'send', question: '查', web: true }, noop, noop), /没有联网实现/);
  await assert.rejects(db.ask('a', { type: 'send', question: '@深度研究',
    mentions: [{ id: 'deep_research', offset: 0 }] }, noop, noop), /重新选择/);
  assert.equal(db.list().length, 0);
  await db.ask('a', { type: 'send', question: '你好' }, noop, noop);
  assert.deepEqual(requests[0]!.tools.map(t => t.id), [...direct, 'agent.find']);
  assert.doesNotMatch(JSON.stringify(requests[0]!.messages), /deep_research/);
});

test('菜单分页不截断可申请集合，公开提及只传递白名单字段', async t => {
  const { db, requests } = fixture(false, [...chatSources, { id: 'extra', install({ offer }) {
    for (let i = 0; i < 60; i++) {
      const id = 'topic.' + i;
      offer(abilityPoint, id, { id, title: '资料' + i, description: '公开说明', requestable: true,
        mentionable: true, tools: [], targets: { search: () => [], resolve: () => undefined } });
    }
  } }]);
  t.after(() => db.close());
  assert.equal(db.choices().length, 20);
  const [choice] = db.choices('资料59');
  assert.equal(choice?.id, 'topic.59');
  assert.ok(choice && !('targets' in choice) && !('tools' in choice));
  await db.ask('a', { type: 'send', question: '介绍' }, noop, noop);
  assert.match(JSON.stringify(requests[0]!.messages), /topic\.59/);
});
