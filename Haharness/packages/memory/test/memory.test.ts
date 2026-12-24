import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHacore } from '@haharness/hacore';
import { changeMemory, queryMemory, registerMemory, sqliteMemory } from '@haharness/memory';

test('独立空间、来源、范围、时间、字面搜索及重启读写', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'memory-'));
  const path = join(folder, 'local.db');
  let db = new DatabaseSync(path);
  t.after(() => { db.close(); rmSync(folder, { recursive: true }); });
  const core = createHacore();
  const store = sqliteMemory(db, 'work');
  registerMemory(core, store);
  const put = { scope: 'A', id: 'x', source: 'local', kind: 'note', text: '完成 10% Task', metadata: { rank: 1 } };
  await core.run(changeMemory, [{ put, at: 11 }, { put: { ...put, scope: 'B' }, at: 10 }]);
  assert.deepEqual(await core.run(queryMemory, { kind: 'note', source: 'local', keyword: '% task', since: 11 }),
    [{ ...put, created: 11, updated: 11 }]);
  assert.equal(store.query({ until: 10 }).length, 1);
  assert.deepEqual(sqliteMemory(db, 'other').query({}), []);
  db.close();
  db = new DatabaseSync(path);
  const reopened = sqliteMemory(db, 'work');
  reopened.change([{ put: { ...put, text: 'done' }, at: 30 }, { remove: { scope: 'B', id: 'x' } }]);
  assert.deepEqual(reopened.query({}), [{ ...put, text: 'done', created: 11, updated: 30 }]);
  assert.throws(() => reopened.change([{ put: { ...put, text: 'wrong' } }, { put: { ...put, id: '' } }]));
  assert.equal(reopened.query({ scope: 'A', id: 'x' })[0]?.text, 'done');
});
