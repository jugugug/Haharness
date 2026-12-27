import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { assemble, type Source } from '@haharness/hacore';
import { defineTool, guidePoint, localOperationPoint } from '@haharness/ability';
import { boundedLoop, runLoop } from '@haharness/loop';
import { generateMessage, lookupWeb, type GeneratedMessage, type MessageInput } from '@haharness/model';
import { chatSources, Conversations } from '@haharness/chat/conversations';

const done = { model: 'mock', text: '完成' };
const noop = () => {};
const call = (id: string, name: string, args: object = {}) => ({ id, name, arguments: JSON.stringify(args) });
const invoke = (...toolCalls: ReturnType<typeof call>[]) => ({ model: 'mock', text: '', toolCalls });
const find = (query = '查一下展馆寄存柜') => call('find', 'agent.find', { query });
const read = call('read', 'locker.color');
const has = (r: MessageInput, id: string) => r.tools.some(t => t.id === id);
const receipts = (r: MessageInput) => r.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));

function setup(t: TestContext, model: (n: number, input: MessageInput) => GeneratedMessage,
  options: { mode?: 'direct' | 'off'; large?: boolean; calls?: number; web?: boolean;
    origin?: string; extra?: Source } = {}) {
  const requests: MessageInput[] = [];
  const state = { active: true, executed: 0, online: 0 };
  const runtime = assemble([...chatSources, ...(options.extra ? [options.extra] : []), {
    id: options.origin ?? 'fixture.origin',
    install({ offer, register }) {
      register(runLoop, (input, core) => boundedLoop({ ...input, maxCalls: options.calls ?? 12 }, core));
      if (options.web) register(lookupWeb, () => { state.online++; throw new Error('不应联网'); });
      register(generateMessage, input => model(requests.push(input), input));
      offer(guidePoint, 'locker.tip', { title: '当日寄存须知', description: '闭馆前凭卡取物', terms: ['寄存柜'] });
      for (let i = 0; i < 5; i++) offer(guidePoint, 'hidden.' + i, {
        title: '展馆寄存柜', description: '隐藏内容', available: () => false,
      });
      offer(localOperationPoint, read.name, {
        terms: ['展馆寄存柜'], available: () => state.active,
        create: () => defineTool({ id: read.name, title: '查看寄存牌颜色', fields: {},
          description: '本地编号查询' + (options.large ? '空'.repeat(40000) : ''),
          effects: { network: false, writes: false },
          execute() { state.executed++; return { data: '石青色', summary: '已读取' }; } }),
      });
    },
  }]);
  const db = new Conversations(':memory:', () => runtime, options.mode);
  t.after(() => db.close());
  return { db, state, requests,
    ask: (id = 'a') => db.ask(id, { type: 'send', question: '测试' }, noop, noop) };
}

test('按用途跨来源发现说明和工具，下一步才提供参数，每个任务独立且查找单独计费', async t => {
  for (const origin of ['vendor.a', 'product.b']) {
    const { ask, requests, state } = setup(t, n => n === 1 ? invoke(find()) : n === 2 ? invoke(read) : done, { origin });
    const a = (await ask()).thread.messages.at(-1)!;
    assert.equal(a.status, 'complete');
    assert.equal(state.executed, 1);
    assert.equal(a.run?.rounds?.[0]?.calls, 2);
    assert.ok(!has(requests[0]!, read.name));
    assert.ok(has(requests[1]!, read.name));
    const hits = receipts(requests[1]!)[0].data.hits;
    assert.deepEqual(hits.map((h: { mode: string }) => h.mode).sort(), ['info', 'ready']);
    assert.match(JSON.stringify(hits), /闭馆前凭卡取物/);
    assert.doesNotMatch(JSON.stringify(requests), /vendor\.a|product\.b|隐藏内容|hidden\.|available/);
    assert.doesNotMatch(JSON.stringify(requests[1]), /石青色/);
    assert.match(JSON.stringify(requests[2]), /石青色/);
    await ask('b');
    assert.ok(!has(requests.at(-1)!, read.name));
  }
});

test('一次跨模块查询覆盖网页、回忆和清单，已允许网页时不重复推荐扩大授权', async t => {
  const { db, requests, state } = setup(t, n => n === 1
    ? invoke(find('查一下最新新闻，结合我上次的决定，列一个待办清单')) : done, { web: true });
  db.change(db.notebook().revision, { type: 'save', text: '上次的决定是私有样本青禾' });
  await db.ask('a', { type: 'send', question: '规划', web: true }, noop, noop);
  const hits = receipts(requests[1]!)[0].data.hits;
  assert.deepEqual(hits.map((h: { id: string }) => h.id).sort(), ['recall.search', 'task.manage', 'web.search']);
  assert.doesNotMatch(JSON.stringify(hits), /青禾|私有样本/);
  assert.equal(state.online, 0);
  assert.equal(state.executed, 0);
});

test('同批猜名不能执行，失败恢复期间仍未加载该操作', async t => {
  const { ask, requests, state } = setup(t, n => n === 1 ? invoke(find(), read) : done);
  const a = (await ask()).thread.messages.at(-1)!;
  assert.equal(state.executed, 0);
  assert.equal(a.actions?.length ?? 0, 0);
  assert.ok(requests.every(r => !has(r, read.name)));
});

test('命中后撤权拦截下一步实际调用，同时移除已过期候选', async t => {
  const { ask, requests, state } = setup(t, n => {
    if (n === 1) return invoke(find());
    if (n === 2) { state.active = false; return invoke(read); }
    return done;
  });
  await ask();
  assert.equal(state.executed, 0);
  assert.ok(has(requests[1]!, read.name));
  assert.ok(!has(requests[2]!, read.name));
  assert.doesNotMatch(JSON.stringify(receipts(requests[2]!)), /locker\.color|寄存牌颜色/);
  assert.equal(receipts(requests[2]!).at(-1).status, 'denied');
});

test('研究命中仅可申请，拒绝后不再提供该候选或网页操作', async t => {
  const { db, requests, state } = setup(t, n => n === 1 ? invoke(find('联网搜索')) : n === 2 ?
    invoke(call('ask', 'tools.request', { id: 'deep_research', reason: '核对' })) : done, { web: true });
  let prompts = 0;
  await db.ask('a', { type: 'send', question: '研究' }, thread => {
    const run = thread.messages.at(-1)!.run!;
    if (run.approval) {
      prompts++;
      db.control('a', run.id, { type: 'reject', ticket: run.approval.ticket });
    }
  }, noop);
  assert.equal(prompts, 1);
  assert.equal(state.online, 0);
  const row = receipts(requests[1]!)[0].data.hits[0];
  assert.deepEqual([row.id, row.mode, row.network], ['deep_research', 'ask', true]);
  assert.ok(requests.every(r => !has(r, 'web.search')));
  assert.doesNotMatch(JSON.stringify(receipts(requests[2]!)), /deep_research/);
  assert.ok(!has(requests[2]!, 'tools.request'));
});

test('已携带本地文件时不在查找结果中提示联网申请', async t => {
  const { db, requests } = setup(t, n => n === 1 ? invoke(find('联网搜索')) : done, { web: true });
  await db.ask('a', { type: 'send', question: '研究', materials: [{ title: '材料', text: '网页' }] }, noop, noop);
  assert.equal(receipts(requests[1]!)[0].data.hits.length, 0);
});

test('仅余一次调用时保留常用工具，放不下的参数不会挤掉当前任务', async t => {
  const short = setup(t, () => done, { calls: 1 });
  await short.ask();
  assert.ok(!has(short.requests[0]!, 'agent.find') && has(short.requests[0]!, 'task.manage'));
  const big = setup(t, n => n === 1 ? invoke(find()) : done, { large: true });
  const a = (await big.ask()).thread.messages.at(-1)!;
  assert.equal(a.status, 'complete');
  assert.ok(!has(big.requests[1]!, read.name));
  assert.doesNotMatch(JSON.stringify(receipts(big.requests[1]!)), /locker\.color/);
  assert.match(JSON.stringify(receipts(big.requests[1]!)), /闭馆前凭卡取物/);
});

test('追加通过预检后清除上轮动态加载和旧查找结果', async t => {
  const { db, requests, state } = setup(t, n => n === 1 ? invoke(find()) : done);
  let changed = false;
  await db.ask('a', { type: 'send', question: '原问题' }, thread => {
    const a = thread.messages.at(-1)!;
    if (!changed && a.actions?.some(action => action.status === 'success')) {
      changed = true;
      db.control('a', a.run!.id, { type: 'supplement', text: '换一个问题' });
    }
  }, noop);
  assert.ok(changed);
  assert.equal(state.executed, 0);
  assert.ok(!has(requests.at(-1)!, read.name));
  assert.match(JSON.stringify(receipts(requests.at(-1)!)), /查找结果已过期/);
});

test('宿主可关闭查找并保留原工具，也能用全量本地扩展做对照', async t => {
  for (const mode of ['off', 'direct'] as const) {
    const { ask, requests } = setup(t, () => done, { mode });
    await ask();
    assert.ok(!has(requests[0]!, 'agent.find') && has(requests[0]!, 'task.manage'));
    assert.equal(has(requests[0]!, read.name), mode === 'direct');
  }
});

test('本地操作不能声明联网或写入，模型编码发生碰撞时在请求前拒绝', async t => {
  for (const [network, writes, ids] of [[true, false, ['test.bad']], [false, true, ['test.bad']],
    [false, false, ['abc_d.e', 'abc.d_e']]] as const) {
    const extra: Source = { id: 'bad', install({ offer }) {
      for (const id of ids) offer(localOperationPoint, id, { create: () => defineTool({
        id, title: '无效操作', description: '无效操作', fields: {}, effects: { network, writes },
        execute() { throw new Error('不应执行'); },
      }) });
    } };
    const { ask, requests } = setup(t, () => done, { extra });
    await assert.rejects(ask(), /只读|冲突/);
    assert.equal(requests.length, 0);
  }
});
