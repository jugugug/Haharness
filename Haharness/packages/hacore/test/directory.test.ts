import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assemble, defineCapability, definePoint, type Install, type Source } from '@haharness/hacore';

const labels = definePoint<readonly string[]>('labels', x => Object.freeze([...x]));
const order = definePoint<number>('order');
const render = defineCapability<string, string>('render');

test('多来源按同一契约查询，多个类型共享条目名称，查询不加载实现', async () => {
  const list = ['标题'];
  let loads = 0;
  const one: Source = { id: 'one', install({ offer, register }) {
    offer(labels, 'item', list);
    offer(order, 'item', 3);
    register(render, { load() { loads++; return value => value.toUpperCase(); } });
  } };
  const runtime = assemble([one, { id: 'two', install({ offer }) { offer(labels, 'other', ['内容']); } }]);
  list.push('额外');
  const rows = runtime.all(labels);
  assert.deepEqual(rows.map(r => [r.origin, r.value]), [['one', ['标题']], ['two', ['内容']]]);
  assert.ok(Object.isFrozen(rows) && Object.isFrozen(rows[0]) && Object.isFrozen(rows[0]!.value));
  assert.equal(runtime.all(order)[0]?.value, 3);
  assert.deepEqual(assemble([]).all(order), []);
  assert.ok(runtime.core.has(render));
  assert.equal(loads, 0);
  assert.equal(await runtime.core.run(render, 'demo'), 'DEMO');
  assert.equal(loads, 1);
});

test('拒绝重复和同名异契约，不向运行时暴露安装接口', () => {
  const other = definePoint<number>('order');
  const one: Source = { id: 'one', install({ offer }) { offer(order, 'a', 1); } };
  assert.throws(() => definePoint(' bad'), TypeError);
  assert.throws(() => assemble([one, one]), { code: 'ALREADY_REGISTERED' });
  assert.throws(() => assemble([one, { ...one, id: 'two' }]), { code: 'ALREADY_REGISTERED' });
  assert.throws(() => assemble([one, { id: 'two', install({ offer }) { offer(other, 'b', 2); } }]),
    { code: 'CONTRACT_MISMATCH' });
  let late!: Install;
  const runtime = assemble([one, { id: 'two', install(api) { late = api; } }]);
  assert.throws(() => runtime.all(other), { code: 'CONTRACT_MISMATCH' });
  assert.throws(() => late.offer(order, 'b', 2), /closed/);
  assert.throws(() => late.register(render, v => v), /closed/);
  assert.ok(!('replace' in runtime.core) && !('offer' in runtime));
  assert.throws(() => assemble([{ id: 'bad', install: (async () => {}) as unknown as Source['install'] }]), /synchronous/);
});

test('装配失败保留当前宿主，切换来源不串用旧运行的声明与实现', async () => {
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const create = (label: string) => assemble([{ id: label, install({ register, offer }) {
    offer(labels, 'a', [label]);
    register(render, async text => {
      if (text) { entered.resolve(); await resume.promise; }
      return label;
    });
  } }]);
  let active = create('A');
  const run = async (input: string) => {
    const current = active;
    const result = await current.core.run(render, input);
    return [current.all(labels)[0]?.origin, result];
  };
  const pending = run('pause');
  await entered.promise;
  assert.throws(() => { active = assemble([{ id: 'bad', install() { throw Error('abort'); } }]); }, /abort/);
  assert.deepEqual(await run(''), ['A', 'A']);
  active = create('B');
  resume.resolve();
  assert.deepEqual(await pending, ['A', 'A']);
  assert.deepEqual(await run(''), ['B', 'B']);
});
