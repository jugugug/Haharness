import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createHacore } from '@haharness/hacore';
import { rankRecords, searchMemory, recallMemory, registerMemory, sqliteMemory } from '@haharness/memory';

test('本地双语检索按匹配程度、时间排序，限定空间和来源，召回去重', () => {
  const records = [
    { scope: 'work', id: '1', text: '构建异常', title: 'TypeScript 日志', updated: 10 },
    { scope: 'work', id: '2', text: '构建异常', updated: 11 },
    { scope: 'work', id: '3', text: '构建成功', updated: 12 },
    { scope: 'other', id: '4', text: 'typescript 构建异常', updated: 13 },
  ];
  const hits = rankRecords(records, { text: 'TypeScript 构建异常', excludeScopes: ['other'] });
  assert.deepEqual(hits.map((h) => h.record.id), ['1', '3']);
  assert.equal(rankRecords(records, { text: '', limit: 1 })[0]?.record.id, '4');
  assert.throws(() => rankRecords(records, { text: '', limit: 0 }), RangeError);
});

test('任务宿主用相同能力检索工作记录，无需应用或模型', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const core = createHacore();
  const store = sqliteMemory(db, 'jobs');
  registerMemory(core, store);
  const base = { scope: 'build', kind: 'log', source: 'job', text: '打包 ESM' };
  store.change([{ put: { ...base, id: 'a' }, at: 9 }, { put: { ...base, id: 'b' }, at: 12 }]);
  assert.equal((await core.run(searchMemory, { text: 'esm' })).length, 2);
  assert.deepEqual((await core.run(recallMemory, { text: '打包' })).map((h) => h.record.id), ['b']);
  assert.equal((await core.run(searchMemory, { text: 'esm', filter: { until: 8 } })).length, 0);
});
