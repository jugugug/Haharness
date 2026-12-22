import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore, defineCapability } from '@haharness/hacore';

test('运行中替换实现，尚未发起的嵌套调用仍使用本次运行的版本', async () => {
  const core = createHacore();
  const format = defineCapability<string, string>('test.format');
  const report = defineCapability<string, string>('test.report');
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();

  core.register(format, (text) => 'old:' + text);
  core.register(report, async (text, context) => {
    started.resolve();
    await resume.promise;
    return context.run(format, text);
  });

  const pending = core.run(report, 'first');
  await started.promise;
  core.replace(format, (text) => 'new:' + text);
  resume.resolve();

  assert.equal(await pending, 'old:first');
  assert.equal(await core.run(report, 'second'), 'new:second');
});

test('并行分支首次调用同一能力只加载一次，分别处理各自的输入', async () => {
  const core = createHacore();
  const double = defineCapability<number, number>('test.double');
  const batch = defineCapability<number[], number[]>('test.batch');
  const ready = Promise.withResolvers<void>();
  let loads = 0;

  core.register(double, {
    async load() {
      loads++;
      await ready.promise;
      return (value: number) => value * 2;
    },
  });
  core.register(batch, (values, context) => {
    const results = values.map((value) => context.run(double, value));
    ready.resolve();
    return Promise.all(results);
  });

  assert.deepEqual(await core.run(batch, [2, 5, 8]), [4, 10, 16]);
  assert.equal(loads, 1);
});

test('首次加载失败后，下次调用可以重新加载并复用成功的实现', async () => {
  const core = createHacore();
  const echo = defineCapability<string, string>('test.echo');
  let attempts = 0;
  core.register(echo, {
    async load() {
      attempts++;
      if (attempts === 1) throw new Error('temporarily unavailable');
      return (text: string) => text;
    },
  });

  await assert.rejects(core.run(echo, 'first'));
  assert.equal(await core.run(echo, 'second'), 'second');
  assert.equal(await core.run(echo, 'third'), 'third');
  assert.equal(attempts, 2);
});
