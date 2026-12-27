import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHacore } from '@haharness/hacore';
import { createCatalog } from '@haharness/ability';
import { baseMemories, memoryTools, recallTools, Notebook, sqliteMemory } from '@haharness/memory';

test('独立个人记忆按原文保存、更新、复查版本，遗忘需确认且排除来源', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'user'), () => ['derived']);
  const context = { core: createHacore(), signal: new AbortController().signal };
  function start(question: string, accept = false) {
    const refs = new Map<string, string>();
    const session = memoryTools(book, {
      question, source: { thread: 'demo', message: 'source' }, refs,
      issue(key) { refs.set(key, 'r1'); return 'r1'; },
      confirm: async () => accept,
    });
    const catalog = createCatalog(session.tools, (tool, args) =>
      tool.id === 'memory.forget' && args ? 'ask' : true,
      { approve: (_, args, signal) => session.approveDeletion(String(args.ref), signal) });
    return (op: string, args = {}) => catalog.execute('memory.' + op, args, context);
  }
  const save = start('记住称呼青禾');
  assert.equal((await save('save', { text: '别的名字', category: 'nickname' })).status, 'failed');
  assert.equal((await save('save', { text: '称呼青禾', category: 'nickname' })).status, 'success');
  assert.equal(baseMemories(book.read()).length, 1);
  const update = start('更正记忆称呼青叶');
  await update('search');
  assert.equal((await update('update', { ref: 'r1', text: '称呼青叶', category: 'nickname' })).status, 'success');
  assert.equal((await save('search')).status, 'failed');
  for (const accept of [false, true]) {
    const forget = start('忘掉称呼青叶', accept);
    await forget('search');
    assert.equal((await forget('read', { ref: 'r1' })).status, 'success');
    assert.equal((await forget('forget', { ref: 'r1' })).status, accept ? 'success' : 'denied');
    assert.equal(book.read().notes.length, accept ? 0 : 1);
  }
  assert.deepEqual(book.excluded(), new Set(['source', 'derived']));
});

test('多来源召回在阅读和恢复时重新验证授权与原文，禁用来源不触发查询', async () => {
  const refs = new Map<string, string>();
  let reads = 0, history = false, text = 'project alpha';
  const context = { core: createHacore(), signal: new AbortController().signal };
  const recall = recallTools({
    snapshot: () => ({ enabled: false, learn: false, instructions: '', history, notes: [], revision: '' }),
    current: () => [],
    history() {
      reads++;
      return [{ kind: 'history', scope: 'demo', id: 'a', title: 'source', text, updated: 1 }];
    },
    overview: () => ({ conversations: 1, userMessages: 1 }),
    onLocalOnly: () => assert.fail(),
    issue(key) { refs.set(key, 'r1'); return 'r1'; }, refs,
  });
  const catalog = createCatalog([...recall.tools, recall.overview], () => true);
  const run = (op: string, args = {}) => catalog.execute('recall.' + op, args, context);
  await run('search');
  assert.equal((await run('overview')).status, 'failed');
  assert.equal(reads, 0);
  history = true;
  await run('search');
  const evidence = [{ kind: 'history', id: 'a', updated: 1 }];
  assert.equal(recall.restore(evidence)[0]?.excerpt, text);
  assert.equal((await run('read', { ref: 'r1' })).status, 'success');
  text = 'different';
  assert.equal((await run('read', { ref: 'r1' })).status, 'failed');
  history = false;
  const before = reads;
  assert.equal((await run('read', { ref: 'r1' })).status, 'failed');
  assert.throws(() => recall.restore(evidence));
  assert.equal(reads, before);
});

test('无法收集关联来源时遗忘不产生部分变更', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'demo'), () => { throw Error('offline'); });
  const state = book.change('', { type: 'save', text: 'demo' });
  assert.throws(() => book.change(state.revision, { type: 'clear' }), /offline/);
  assert.deepEqual(book.read(), state);
});

test('独立使用 Memory 时，禁止记忆同时约束目录和直接保存、更新，关闭后隐藏读写', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'user'), () => []);
  book.change(book.read().revision, { type: 'save', text: '旧称呼' });
  const kit = memoryTools(book, { question: '不要记住我叫青禾', source: { thread: 'a', message: 'q' },
    refs: new Map([['note:' + book.read().notes[0]!.id, 'r1']]), issue: () => 'r1' });
  const catalog = createCatalog(kit.tools, () => true);
  for (const id of ['memory.save', 'memory.update']) {
    const args = { text: '我叫青禾', category: 'other', ...(id === 'memory.update' && { ref: 'r1' }) };
    assert.equal((await catalog.execute(id, args, { core: createHacore(), signal: new AbortController().signal })).status, 'failed');
    assert.equal(kit.available(id, true), false);
  }
  assert.deepEqual(book.read().notes.map(n => n.text), ['旧称呼']);
  assert.ok(kit.available('memory.search', true));
  book.change(book.read().revision, { type: 'options', key: 'enabled', value: false });
  assert.ok(kit.tools.every(tool => !kit.available(tool.id, true)));
});
