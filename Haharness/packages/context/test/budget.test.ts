import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBuilder, ContextOverflow } from '@haharness/context';

test('多个来源独立分配容量，去重只针对明确声明的键', () => {
  const build = createBuilder({ estimated: false, count: () => 2 });
  const input = {
    capacity: 12, reserve: 2, limits: { logs: 2, result: 4 },
    sections: [
      { id: 'early', parts: ['1'], group: 'logs' },
      { id: 'recent', parts: ['2'], group: 'logs', dedupeKey: 'same', priority: 10 },
      { id: 'duplicate', parts: ['2'], group: 'result', dedupeKey: 'same' },
      { id: 'final', parts: ['3'], group: 'result', required: true },
    ],
  };
  const report = build(input);
  assert.deepEqual(report.included, ['recent', 'final']);
  assert.deepEqual(report.groups, { result: 2, logs: 2 });
  assert.throws(() => build({ ...input, limits: { result: 1 } }), ContextOverflow);
  assert.throws(() => build({ ...input, limits: { result: -1 } }), RangeError);
});
