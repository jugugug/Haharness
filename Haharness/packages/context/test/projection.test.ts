import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assemble } from '@haharness/hacore';
import { buildContext, calibrate, contextCounter, ContextOverflow, createBuilder, excerptText,
  installContext, projectResults } from '@haharness/context';

test('同步预检与异步构建共享本次装配的计数器、校准系数、图片成本与临界值', async () => {
  const runtime = assemble([{ id: 'measured', install(api) {
    installContext(api, { estimated: false, count: s => s.parts.join('').length });
  } }]);
  const preview = createBuilder(contextCounter(runtime));
  const input = { capacity: 10, reserve: 2, factor: 1.25,
    sections: [{ id: 'question', parts: ['第一', '二'], extra: 4, required: true }] };
  const report = preview(input);
  assert.equal(report.used, 8);
  assert.equal(report.estimated, false);
  assert.deepEqual(await runtime.core.run(buildContext, input), report);
  const over = { ...input, capacity: 9 };
  assert.throws(() => preview(over), ContextOverflow);
  await assert.rejects(runtime.core.run(buildContext, over), ContextOverflow);
  assert.throws(() => createBuilder(contextCounter(assemble([])))(input), ContextOverflow);
});

function pair(id: string, content: string) {
  return [{ role: 'assistant', content: '', toolCalls: [{ id, name: 'read' }] }, { role: 'tool', callId: id, content }];
}

test('回执投影整组淘汰、先执行失效策略，保留调用配对且不改写原始输入', () => {
  const steps = [...pair('old', 'old result'), ...pair('last', 'private')];
  const seen: string[] = [];
  const { projected, compressedCount } = projectResults(steps, { maxBytes: 360, project(name, id) {
    seen.push(name + '/' + id);
    return { content: '已失效', fixed: true };
  } });
  assert.deepEqual(seen, ['read/last']);
  assert.deepEqual(projected, pair('last', '已失效'));
  assert.equal(compressedCount, 1);
  assert.equal(steps.at(-1)?.content, 'private');
  assert.throws(() => projectResults(steps.slice(-1), {}), /配对/);
});

test('长回执区分摘录和省略，校准在边界内，摘录保留头尾', () => {
  const steps = pair('big', '文'.repeat(3000));
  const large = projectResults(steps, {});
  assert.equal(JSON.parse(large.projected[1]!.content).status, 'partial');
  assert.equal(large.compressedCount, 1);
  const small = projectResults(steps, { maxBytes: 400 });
  assert.equal(JSON.parse(small.projected[1]!.content).status, 'omitted');
  assert.equal(excerptText('  abcdefgh  ', 4), 'abc\n…（中间省略 4 字）…\nh');
  assert.equal(calibrate(1, 0, 10), 1);
  assert.equal(calibrate(1, 1000, 10), 1.5);
  assert.equal(calibrate(1, 1, 1000), 0.75);
});

test('按宿主计量候选，只淘汰必要的旧组，固定回执和最新证据保留', () => {
  const steps = [...pair('old', 'a'.repeat(400)), ...pair('last', '证据'.repeat(100))];
  const checked = projectResults(steps, { fits: candidate => candidate.length <= 2 });
  assert.deepEqual(checked.projected, steps.slice(2));
  assert.equal(checked.compressedCount, 1);
  const pressure = projectResults(steps, { fits: () => false, project: (_, id, content) => ({
    content, fixed: id === 'last',
  }) });
  assert.deepEqual(pressure.projected, steps.slice(2));
  assert.equal(pressure.compressedCount, 1);
  assert.deepEqual(projectResults(steps, { fits: () => true }).projected, steps);
});
