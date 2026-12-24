import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildContext, ContextOverflow, createBuilder } from '@haharness/context';
import { createHacore } from '@haharness/hacore';

const core = createHacore();
core.register(buildContext, createBuilder({ estimated: false, count: ({ parts }) => parts.join('').length }));
const input = {
  capacity: 10, reserve: 3,
  sections: [
    { id: 'project', parts: ['AB'], priority: 9 },
    { id: 'early', parts: ['1', '23'] },
    { id: 'recent', parts: ['4', '56'] },
    { id: 'goal', parts: ['XY'], required: true },
  ],
};

test('先保留必要材料与高优先级，同级优先较晚的整组，输出恢复原顺序', async () => {
  assert.deepEqual(await core.run(buildContext, input), {
    included: ['project', 'recent', 'goal'], omitted: ['early'], used: 7, available: 7, estimated: false,
  });
  assert.equal(createBuilder()({ ...input, capacity: 200 }).estimated, true);
});

test('必要材料溢出、重复标识、非法预算和计量结果均拒绝', async () => {
  await assert.rejects(core.run(buildContext, { ...input, capacity: 4 }), ContextOverflow);
  await assert.rejects(core.run(buildContext, { ...input, sections: [...input.sections, ...input.sections] }), TypeError);
  assert.throws(() => createBuilder()({ ...input, reserve: -1 }), RangeError);
  assert.throws(() => createBuilder({ estimated: true, count: () => NaN })(input), RangeError);
});
