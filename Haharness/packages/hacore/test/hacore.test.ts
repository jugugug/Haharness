import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore, defineCapability, HacoreError } from '@haharness/hacore';

test('宿主相互隔离，查询和未选中的分支都不加载实现', async () => {
  const core = createHacore();
  const other = createHacore();
  const title = defineCapability<string, string>('title');
  const print = defineCapability<string, string>('print');
  let loaded = 0;
  core.register(title, {
    load() {
      loaded++;
      return (text) => text.toUpperCase();
    },
  });
  for (const host of [core, other]) {
    host.register(print, async (text, context) => {
      if (!context.has(title) || !text) return text;
      return context.run(title, text);
    });
  }
  assert.equal(core.has(title), true);
  assert.equal(other.has(title), false);
  assert.equal(await other.run(print, 'abc'), 'abc');
  assert.equal(await core.run(print, ''), '');
  assert.equal(loaded, 0);
  assert.equal(await core.run(print, 'abc'), 'ABC');
  assert.equal(loaded, 1);
});

test('拒绝重复注册、替换不存在的能力和同名异型契约，保留原实现', async () => {
  const core = createHacore();
  const length = defineCapability<string, number>('length');
  const conflict = defineCapability<number, string>('length');
  assert.throws(() => defineCapability('  '), TypeError);
  assert.throws(() => core.replace(length, () => 0), { code: 'NOT_REGISTERED' });
  core.register(length, (value) => value.length);
  assert.throws(() => core.register(length, () => 0), { code: 'ALREADY_REGISTERED' });
  assert.equal(core.has(conflict), false);
  assert.throws(() => core.replace(conflict, String), { code: 'CONTRACT_MISMATCH' });
  await assert.rejects(core.run(conflict, 1), { code: 'CONTRACT_MISMATCH' });
  assert.equal(await core.run(length, 'abc'), 3);
});

test('缺失依赖和循环调用都给出完整路径，顺序重复调用可以运行', async () => {
  const core = createHacore();
  const outer = defineCapability<number, number>('outer');
  const inner = defineCapability<number, number>('inner');
  core.register(outer, async (input, ctx) => ctx.run(inner, await ctx.run(inner, input)));
  await assert.rejects(core.run(outer, 0), {
    code: 'NOT_REGISTERED', path: ['outer', 'inner'],
  });
  core.register(inner, (input, ctx) => ctx.run(outer, input));
  await assert.rejects(core.run(outer, 0), {
    code: 'CIRCULAR_CALL', path: ['outer', 'inner', 'outer'],
  });
  core.replace(inner, (value) => value + 1);
  assert.equal(await core.run(outer, 0), 2);
});

test('延迟加载保留实例方法的接收者，替换时不继承旧缓存', async () => {
  class Prefix {
    constructor(readonly value: string) {}
    load() {
      return (text: string) => this.value + text;
    }
  }
  const core = createHacore();
  const format = defineCapability<string, string>('format');
  core.register(format, new Prefix('a:'));
  assert.equal(await core.run(format, 'one'), 'a:one');
  core.replace(format, new Prefix('b:'));
  assert.equal(await core.run(format, 'two'), 'b:two');
});

test('加载错误保留原因，业务错误按原对象传播且不清除已加载的实现', async () => {
  const core = createHacore();
  const parse = defineCapability<string, number>('parse');
  const unavailable = new Error('unavailable');
  const invalid = new Error('invalid');
  core.register(parse, { load() { throw unavailable; } });
  await assert.rejects(core.run(parse, '1'), (error) =>
    error instanceof HacoreError && error.code === 'LOAD_FAILED' && error.cause === unavailable,
  );
  let loads = 0;
  core.replace(parse, {
    load() {
      loads++;
      return (value) => {
        if (!value) throw invalid;
        return Number(value);
      };
    },
  });
  await assert.rejects(core.run(parse, ''), (error) => error === invalid);
  assert.equal(await core.run(parse, '42'), 42);
  assert.equal(loads, 1);
});
