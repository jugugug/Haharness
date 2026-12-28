import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHacore } from '@haharness/hacore';
import { createCatalog } from '@haharness/ability';
import {
  aboutMemories, aboutNotes, baseMemories, memoryNotes, memoryTools, recallTools,
  selectAboutMemories, Notebook, sqliteMemory, type Memory,
} from '@haharness/memory';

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
    snapshot: () => ({ enabled: false, learn: false, instructions: '', history, notes: [], revision: '', schemaVersion: 3 }),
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

test('Memory 3.0 升级覆盖全部旧形态：复现并消除 v0.0.8 展示差异、不扩大按需范围且重复启动幂等', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = sqliteMemory(db, 'personal');
  const scope = 'local-user';
  // 模拟 v0.0.8 及更早版本混合数据：
  // 1. 旧手填 about（无 category/usage）
  // 2. v0.0.8 自动学到的称呼（kind=saved, usage=base —— 导致旧版“关于你”空白但默认请求已携带）
  // 3. v0.0.8 明确保存的基础身份（kind=saved, usage=base）
  // 4. v0.0.8 手动改成按需的称呼（kind=saved, category=nickname, usage=lookup —— 严禁升格进关于你）
  // 5. v0.0.8 项目代号（usage=lookup）
  // 6. Memory 1.0 缺字段按需记录（kind=saved，无 category/usage）
  // 7. 旧设置、指令与遗忘排除记录
  store.change([
    { put: { scope, id: 'settings', kind: 'preferences', text: '', source: 'local',
      metadata: { enabled: true, learn: false, history: true, instructions: '先说结论', revision: 'rev-v2' } }, at: 50 },
    { put: { scope, id: 'legacy-about', kind: 'note', text: '旧手填背景：在深圳工作', source: 'manual',
      metadata: { kind: 'about', origin: 'manual' } }, at: 100 },
    { put: { scope, id: 'learned-nick', kind: 'note', text: '叫我小竹', source: 'learned',
      metadata: { kind: 'saved', origin: 'learned', category: 'nickname', usage: 'base',
        source: { thread: 't1', message: 'm1', updated: 110 } } }, at: 120 },
    { put: { scope, id: 'explicit-id', kind: 'note', text: '负责星舟产品设计', source: 'explicit',
      metadata: { kind: 'saved', origin: 'explicit', category: 'identity', usage: 'base',
        source: { thread: 't2', message: 'm2', updated: 210 } } }, at: 220 },
    { put: { scope, id: 'lookup-nick', kind: 'note', text: '备用称呼小雨', source: 'learned',
      metadata: { kind: 'saved', origin: 'learned', category: 'nickname', usage: 'lookup',
        source: { thread: 't3', message: 'm3', updated: 310 } } }, at: 320 },
    { put: { scope, id: 'project-code', kind: 'note', text: '星舟项目代号是云帆', source: 'explicit',
      metadata: { kind: 'saved', origin: 'explicit', category: 'project', usage: 'lookup',
        source: { thread: 't4', message: 'm4', updated: 410 } } }, at: 420 },
    { put: { scope, id: 'legacy-saved', kind: 'note', text: '旧版无字段按需记录', source: 'explicit',
      metadata: { kind: 'saved', origin: 'explicit' } }, at: 450 },
    { put: { scope, id: 'excluded-msg', kind: 'exclude', text: '', source: 'forget' }, at: 460 },
  ]);

  // 确认 v0.0.8 迁移前确实存在展示差异：旧版 aboutOf 只看 kind==='about'，漏掉了 learned-nick 与 explicit-id
  const rawBefore = store.query({ scope, kind: 'note' });
  assert.deepEqual(rawBefore.filter(r => r.metadata?.kind === 'about').map(r => r.id), ['legacy-about']);
  assert.deepEqual(
    rawBefore.filter(r => r.metadata?.usage === 'base' || (!r.metadata?.usage && r.metadata?.kind === 'about')).map(r => r.id),
    ['legacy-about', 'learned-nick', 'explicit-id'],
  );

  // 升级到 Memory 3.0
  const book = new Notebook(store);
  const state = book.read();
  assert.equal(state.schemaVersion, 3);
  assert.equal(state.revision, 'rev-v2');
  assert.equal(state.enabled, true);
  assert.equal(state.learn, false);
  assert.equal(state.history, true);
  assert.equal(state.instructions, '先说结论');
  assert.deepEqual(book.excluded(), new Set(['excluded-msg']));
  assert.equal(state.notes.length, 6);

  // 旧基础资料统一进入「关于你」，展示与默认请求完全一致
  assert.deepEqual(aboutNotes(state).map(n => n.id), ['legacy-about', 'learned-nick', 'explicit-id']);
  assert.deepEqual(aboutMemories(state).map(m => m.id), ['note:legacy-about', 'note:learned-nick', 'note:explicit-id']);

  // 原按需内容（含手动改成按需的称呼）绝不进入「关于你」或默认背景
  assert.deepEqual(memoryNotes(state).map(n => n.id), ['lookup-nick', 'project-code', 'legacy-saved']);
  const lookupNick = state.notes.find(n => n.id === 'lookup-nick')!;
  assert.equal(lookupNick.section, 'memory');
  assert.equal(lookupNick.category, 'nickname');
  assert.deepEqual(lookupNick.source, { thread: 't3', message: 'm3', updated: 310 });

  // 验证来源和用户修改保留
  assert.equal(state.notes.find(n => n.id === 'legacy-about')?.origin, 'manual');
  assert.deepEqual(state.notes.find(n => n.id === 'learned-nick')?.source, { thread: 't1', message: 'm1', updated: 110 });
  assert.deepEqual(state.notes.find(n => n.id === 'explicit-id')?.source, { thread: 't2', message: 'm2', updated: 210 });

  // 重复启动完全幂等，零写入
  let writes = 0;
  const wrapped: Memory = {
    query: (q) => store.query(q),
    change: (c) => { writes++; store.change(c); },
  };
  const restarted = new Notebook(wrapped);
  assert.equal(writes, 0);
  assert.deepEqual(restarted.read(), state);
});

test('分库测试相互冲突的称呼：手改优先、较新优先、手填共存且绝不丢记录', t => {
  // 库 A：手改称呼(早) vs 自动学到称呼(晚) —— 手改优先留在关于你，自动学到降级到记忆不丢
  {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    const store = sqliteMemory(db, 'personal');
    store.change([
      { put: { scope: 'local-user', id: 'n-manual', kind: 'note', text: '手改称呼老陈', source: 'manual',
        metadata: { kind: 'saved', origin: 'manual', category: 'nickname', usage: 'base' } }, at: 100 },
      { put: { scope: 'local-user', id: 'n-learned', kind: 'note', text: '学到称呼小竹', source: 'learned',
        metadata: { kind: 'saved', origin: 'learned', category: 'nickname', usage: 'base',
          source: { thread: 't1', message: 'm1' } } }, at: 500 },
    ]);
    const state = new Notebook(store).read();
    assert.equal(state.notes.length, 2);
    assert.deepEqual(aboutNotes(state).map(n => n.id), ['n-manual']);
    assert.deepEqual(memoryNotes(state).map(n => n.id), ['n-learned']);
    assert.equal(state.notes.find(n => n.id === 'n-learned')?.source?.message, 'm1');
  }
  // 库 B：两条非手改称呼冲突 —— 较新胜出留在关于你，较旧降级到记忆不丢
  {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    const store = sqliteMemory(db, 'personal');
    store.change([
      { put: { scope: 'local-user', id: 'n-old', kind: 'note', text: '旧称呼小竹', source: 'learned',
        metadata: { kind: 'saved', origin: 'learned', category: 'nickname', usage: 'base' } }, at: 100 },
      { put: { scope: 'local-user', id: 'n-new', kind: 'note', text: '新称呼小雨', source: 'explicit',
        metadata: { kind: 'saved', origin: 'explicit', category: 'nickname', usage: 'base' } }, at: 300 },
    ]);
    const state = new Notebook(store).read();
    assert.equal(state.notes.length, 2);
    assert.deepEqual(aboutNotes(state).map(n => n.id), ['n-new']);
    assert.deepEqual(memoryNotes(state).map(n => n.id), ['n-old']);
  }
  // 库 C：旧手填 about（无 category）与旧 base 称呼并存 —— 均纳入关于你不丢失，且称呼优先级 99 最高
  {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    const store = sqliteMemory(db, 'personal');
    store.change([
      { put: { scope: 'local-user', id: 'hand-about', kind: 'note', text: '以前大家叫我老林', source: 'manual',
        metadata: { kind: 'about', origin: 'manual' } }, at: 100 },
      { put: { scope: 'local-user', id: 'base-nick', kind: 'note', text: '叫我小林', source: 'explicit',
        metadata: { kind: 'saved', origin: 'explicit', category: 'nickname', usage: 'base' } }, at: 200 },
    ]);
    const state = new Notebook(store).read();
    assert.deepEqual(aboutNotes(state).map(n => n.id), ['hand-about', 'base-nick']);
    const materials = aboutMemories(state);
    assert.equal(materials.find(m => m.id === 'note:base-nick')?.priority, 99);
    assert.ok((materials.find(m => m.id === 'note:hand-about')?.priority ?? 0) < 99);
  }
  // 库 D：异常重复文本跨 base / lookup —— 去重不留两份独立事实
  {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    const store = sqliteMemory(db, 'personal');
    store.change([
      { put: { scope: 'local-user', id: 'dup-base', kind: 'note', text: '叫我小竹', source: 'learned',
        metadata: { kind: 'saved', origin: 'learned', category: 'nickname', usage: 'base' } }, at: 100 },
      { put: { scope: 'local-user', id: 'dup-lookup', kind: 'note', text: '叫我小竹。', source: 'explicit',
        metadata: { kind: 'saved', origin: 'explicit', category: 'other', usage: 'lookup',
          source: { thread: 't', message: 'm' } } }, at: 200 },
    ]);
    const state = new Notebook(store).read();
    assert.equal(state.notes.length, 1);
    assert.equal(state.notes[0]?.section, 'about');
    assert.equal(state.notes[0]?.source?.message, 'm');
  }
});

test('旧基础资料总量超过 2000 字不静默截断，容量不足时明确优先保留首选称呼与手改身份', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = sqliteMemory(db, 'personal');
  const chunkA = '旧背景甲'.repeat(250); // 1000 字 ≈ 3000 字节
  const chunkB = '旧背景乙'.repeat(250); // 1000 字 ≈ 3000 字节
  const chunkC = '旧背景丙'.repeat(250); // 1000 字 ≈ 3000 字节
  store.change([
    { put: { scope: 'local-user', id: 'nick', kind: 'note', text: '首选称呼：小竹', source: 'learned',
      metadata: { kind: 'saved', origin: 'learned', category: 'nickname', usage: 'base' } }, at: 10 },
    { put: { scope: 'local-user', id: 'id-manual', kind: 'note', text: '手改身份：星舟产品架构师', source: 'manual',
      metadata: { kind: 'saved', origin: 'manual', category: 'identity', usage: 'base' } }, at: 20 },
    { put: { scope: 'local-user', id: 'long-a', kind: 'note', text: chunkA, source: 'manual',
      metadata: { kind: 'about', origin: 'manual' } }, at: 30 },
    { put: { scope: 'local-user', id: 'long-b', kind: 'note', text: chunkB, source: 'manual',
      metadata: { kind: 'about', origin: 'manual' } }, at: 40 },
    { put: { scope: 'local-user', id: 'long-c', kind: 'note', text: chunkC, source: 'manual',
      metadata: { kind: 'about', origin: 'manual' } }, at: 50 },
  ]);

  const book = new Notebook(store);
  const state = book.read();
  assert.equal(aboutNotes(state).length, 5);
  assert.equal(state.notes.find(n => n.id === 'long-a')?.text.length, 1000);
  assert.equal(state.notes.find(n => n.id === 'long-b')?.text.length, 1000);
  assert.equal(state.notes.find(n => n.id === 'long-c')?.text.length, 1000);

  // 背景容量 6800 字节下：首选称呼、手改身份和最新长条必然保留，最旧超额条目明确省略
  const selected = selectAboutMemories(state, 6800);
  assert.ok(selected.included.some(n => n.id === 'nick'), '首选称呼必须优先保留');
  assert.ok(selected.included.some(n => n.id === 'id-manual'), '手改身份必须优先保留');
  assert.ok(selected.omitted.length >= 1, '超出 6800 字节的较旧长条目应明确进入省略列表');
  assert.equal(selected.included.length + selected.omitted.length, 5);

  // 独立修改自定义指令不会截断或改动超 2000 字的关于你
  const afterInstr = book.change(state.revision, { type: 'instructions', instructions: '简洁回复' });
  assert.equal(afterInstr.instructions, '简洁回复');
  assert.equal(aboutNotes(afterInstr).length, 5);
});

test('迁移中断时整批回滚无部分写入，修复故障后重新打开迁移成功', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const raw = sqliteMemory(db, 'personal');
  raw.change([
    { put: { scope: 'local-user', id: 'legacy-1', kind: 'note', text: '叫我小竹', source: 'learned',
      metadata: { kind: 'saved', origin: 'learned', category: 'nickname', usage: 'base' } }, at: 100 },
    { put: { scope: 'local-user', id: 'legacy-2', kind: 'note', text: '项目云帆', source: 'explicit',
      metadata: { kind: 'saved', origin: 'explicit', category: 'project', usage: 'lookup' } }, at: 200 },
  ]);
  const beforeRows = raw.query({ scope: 'local-user' });

  // 模拟写库中途崩溃：第一条写入后强制抛错
  const flaky: Memory = {
    query: (q) => raw.query(q),
    change(changes) {
      raw.change([changes[0]!, { put: { scope: '', id: 'bad', kind: 'note', source: 'x', text: '' } }]);
    },
  };
  assert.throws(() => new Notebook(flaky));
  // SQLite SAVEPOINT 回滚后原库一字未改
  assert.deepEqual(raw.query({ scope: 'local-user' }), beforeRows);

  // 恢复正常存储后重启，迁移完整成功
  const recovered = new Notebook(raw);
  const state = recovered.read();
  assert.equal(state.schemaVersion, 3);
  assert.equal(state.notes.find(n => n.id === 'legacy-1')?.section, 'about');
  assert.equal(state.notes.find(n => n.id === 'legacy-2')?.section, 'memory');
});

test('用户手改优先、防已排除旧来源再生、分范围清空保持自定义指令与隔离边界', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'personal'));
  let state = book.change('', { type: 'instructions', instructions: '使用简洁中文' });
  state = book.change(state.revision, { type: 'save', section: 'about', category: 'identity', text: '资深交互设计师' });
  state = book.change(state.revision, { type: 'save', section: 'memory', category: 'project', text: '项目代号：云帆' });
  const manualIdentity = aboutNotes(state)[0]!;
  assert.equal(manualIdentity.origin, 'manual');

  // 自动了解不能覆盖用户手改记录
  assert.throws(() => book.remember(state, {
    text: '初级设计师', evidence: '初级设计师', origin: 'learned',
    source: { thread: 't1', message: 'm1' }, old: manualIdentity,
  }), /手动维护/);

  // 明确要求更正时允许更新
  const updated = book.remember(state, {
    text: '产品设计负责人', evidence: '我负责产品设计', origin: 'explicit',
    source: { thread: 't2', message: 'm2' }, old: manualIdentity,
  });
  assert.equal(updated?.text, '产品设计负责人');
  assert.equal(updated?.evidence, '我负责产品设计');

  // 删除后尝试用原已排除消息再生被拒
  state = book.read();
  state = book.change(state.revision, { type: 'delete', id: updated!.id });
  assert.ok(book.excluded().has('m2'));
  assert.throws(() => book.remember(state, {
    text: '产品设计负责人', evidence: '我负责产品设计', origin: 'explicit',
    source: { thread: 't2', message: 'm2' },
  }), /移除/);

  // 分范围清空：清空按需记忆不影响关于你与自定义指令
  state = book.change(state.revision, { type: 'save', section: 'about', category: 'nickname', text: '小竹' });
  state = book.change(state.revision, { type: 'clear', scope: 'memory' });
  assert.equal(memoryNotes(state).length, 0);
  assert.equal(aboutNotes(state).length, 1);
  assert.equal(state.instructions, '使用简洁中文');

  // 清空关于你不影响按需记忆与自定义指令
  state = book.change(state.revision, { type: 'save', section: 'memory', category: 'project', text: '设备：ThinkPad' });
  state = book.change(state.revision, { type: 'clear', scope: 'about' });
  assert.equal(aboutNotes(state).length, 0);
  assert.equal(memoryNotes(state).length, 1);
  assert.equal(state.instructions, '使用简洁中文');
});

test('阶段二依据校验：允许精简概括并保留原话依据，拦截编造实体、否定反转、他人、假设、临时与短禁记', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'user'));
  const context = { core: createHacore(), signal: new AbortController().signal };
  function runTurn(question: string) {
    const refs = new Map<string, string>();
    let seq = 0;
    const kit = memoryTools(book, {
      question,
      source: { thread: 't', message: 'm-' + Math.random() },
      refs,
      issue(key) {
        if (!refs.has(key)) refs.set(key, 'r' + (++seq));
        return refs.get(key)!;
      },
    });
    const catalog = createCatalog(kit.tools, () => true);
    return {
      kit,
      exec: (op: string, args: Record<string, unknown> = {}) => catalog.execute('memory.' + op, args, context),
    };
  }

  // 1. 允许精简概括 + 逐字原话依据
  const okTurn = runTurn('以后叫我小竹，我负责星舟项目的产品设计。请记住，项目代号是云帆。');
  assert.equal((await okTurn.exec('save', { text: '首选称呼：小竹', quote: '以后叫我小竹', category: 'nickname', section: 'about' })).status, 'success');
  assert.equal((await okTurn.exec('save', { text: '负责星舟项目的产品设计', quote: '我负责星舟项目的产品设计', category: 'identity', section: 'about' })).status, 'success');
  assert.equal((await okTurn.exec('save', { text: '星舟项目代号：云帆', quote: '我负责星舟项目的产品设计。请记住，项目代号是云帆', category: 'project', section: 'memory' })).status, 'success');
  assert.equal(aboutNotes(book.read()).length, 2);
  assert.equal(memoryNotes(book.read()).length, 1);
  assert.equal(book.read().notes.find(n => n.category === 'nickname')?.evidence, '以后叫我小竹');

  // 2. 拦截幻觉/篡改实体/捏造数字/否定反转
  const hallucinate = runTurn('你好，项目代号是云帆，我负责产品设计，我不喜欢甜食');
  assert.equal((await hallucinate.exec('save', { text: '首选称呼：小明', quote: '你好', category: 'nickname' })).status, 'failed');
  assert.equal((await hallucinate.exec('save', { text: '项目代号：天河', quote: '项目代号是云帆', category: 'project' })).status, 'failed');
  assert.equal((await hallucinate.exec('save', { text: '产品设计10年经验', quote: '我负责产品设计', category: 'identity' })).status, 'failed');
  assert.equal((await hallucinate.exec('save', { text: '喜欢甜食', quote: '我不喜欢甜食', category: 'preference' })).status, 'failed');
  // 保留否定语义时允许保存
  assert.equal((await hallucinate.exec('save', { text: '不喜欢甜食', quote: '我不喜欢甜食', category: 'preference' })).status, 'success');

  // 3. 拦截他人、假设、临时要求与「这条别记」
  const dad = runTurn('我爸喜欢摄影');
  assert.equal((await dad.exec('save', { text: '喜欢摄影', quote: '我爸喜欢摄影', category: 'preference', section: 'about' })).status, 'failed');
  assert.equal((await dad.exec('save', { text: '我爸喜欢摄影', quote: '我爸喜欢摄影', category: 'other', section: 'about' })).status, 'failed');
  assert.equal((await dad.exec('save', { text: '我爸喜欢摄影', quote: '我爸喜欢摄影', category: 'other', section: 'memory' })).status, 'failed');

  const dadExplicitBad = runTurn('请记住我爸喜欢摄影');
  assert.equal((await dadExplicitBad.exec('save', { text: '喜欢摄影', quote: '我爸喜欢摄影', category: 'other', section: 'memory' })).status, 'failed');
  assert.equal((await dadExplicitBad.exec('save', { text: '我爸喜欢摄影', quote: '我爸喜欢摄影', category: 'preference', section: 'about' })).status, 'failed');
  assert.equal((await dadExplicitBad.exec('save', { text: '我爸喜欢摄影', quote: '我爸喜欢摄影', category: 'other', section: 'memory' })).status, 'success');

  const hyp = runTurn('假设我是医生');
  assert.equal((await hyp.exec('save', { text: '医生', quote: '假设我是医生', category: 'identity' })).status, 'failed');

  const temp = runTurn('这次叫我小雨');
  assert.equal((await temp.exec('save', { text: '小雨', quote: '这次叫我小雨', category: 'nickname' })).status, 'failed');

  const noRetain = runTurn('这条别记，以后叫我小雪');
  assert.equal(noRetain.kit.available('memory.save', true), false);
  assert.equal((await noRetain.exec('save', { text: '小雪', quote: '以后叫我小雪', category: 'nickname' })).status, 'failed');
});

test('复审机制单测：重叠依据清理、双向分句作用域、跨目标更新隔离、否定与他人边界无误伤', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'user'));
  const context = { core: createHacore(), signal: new AbortController().signal };

  function runTurn(question: string) {
    const refs = new Map<string, string>();
    let seq = 0;
    const kit = memoryTools(book, {
      question,
      source: { thread: 't', message: 'm-' + Math.random() },
      refs,
      issue(key) {
        if (!refs.has(key)) refs.set(key, 'r' + (++seq));
        return refs.get(key)!;
      },
    });
    const catalog = createCatalog(kit.tools, () => true);
    return {
      kit,
      exec: (op: string, args: Record<string, unknown> = {}) => catalog.execute('memory.' + op, args, context),
    };
  }

  // 1. 删除 2 字称呼时，同样清理其他条目的重叠 evidence，同时保留其 text 与 source
  let st = book.read();
  const n1 = book.remember(st, { text: '小竹', evidence: '以后叫我小竹', origin: 'learned', source: { thread: 't', message: 'm1' }, category: 'nickname', section: 'about' })!;
  st = book.read();
  const n2 = book.remember(st, { text: '项目代号：云帆', evidence: '以后叫我小竹，项目代号是云帆', origin: 'explicit', source: { thread: 't', message: 'm1' }, category: 'project', section: 'memory' })!;
  book.change(book.read().revision, { type: 'delete', id: n1.id });
  const remained = book.read().notes.find(n => n.id === n2.id)!;
  assert.equal(remained.text, '项目代号：云帆');
  assert.equal(remained.evidence, undefined);
  assert.deepEqual(remained.source, { thread: 't', message: 'm1' });

  // 2. 存储层直接禁止助手新建 project/other 写入 about，允许保留旧 about(other) 记录分区
  st = book.read();
  assert.throws(() => book.remember(st, { text: '项目代号：星河', origin: 'explicit', source: { thread: 't', message: 'm2' }, category: 'project', section: 'about' }), /默认背景/);
  assert.throws(() => book.remember(st, { text: '杂项记录', origin: 'explicit', source: { thread: 't', message: 'm2' }, category: 'other', section: 'about' }), /默认背景/);
  st = book.change(book.read().revision, { type: 'save', section: 'about', category: 'other', text: '旧手填背景：在深圳工作' });
  const legacyOther = aboutNotes(st)[0]!;
  const updatedLegacy = book.remember(book.read(), { text: '目前在杭州工作', origin: 'explicit', source: { thread: 't', message: 'm3' }, old: legacyOther, category: 'other' });
  assert.equal(updatedLegacy?.section, 'about');

  // 3. 关闭自动了解：反向顺序“请记住项目代号是云帆，我是设计师”仅授权左分句；跨目标更新与普通“把这段话改成英文”均被拒绝
  book.change(book.read().revision, { type: 'clear', scope: 'all' });
  book.change(book.read().revision, { type: 'options', key: 'learn', value: false });
  book.change(book.read().revision, { type: 'save', section: 'about', category: 'identity', text: '我是工程师' });

  const reverseOrder = runTurn('请记住项目代号是云帆，我是设计师');
  assert.equal((await reverseOrder.exec('save', { text: '我是设计师', category: 'identity', section: 'about' })).status, 'failed');
  assert.equal((await reverseOrder.exec('save', { text: '项目代号是云帆', category: 'project', section: 'memory' })).status, 'success');

  const crossTarget = runTurn('请记住，项目代号是星河');
  await crossTarget.exec('search', { query: '工程师' });
  assert.equal((await crossTarget.exec('update', { ref: 'r1', text: '项目代号是星河', quote: '项目代号是星河' })).status, 'failed');

  const nonMemoryBa = runTurn('请把这段话改成英文');
  assert.equal(nonMemoryBa.kit.available('memory.save', true), false);
  await nonMemoryBa.exec('search', { query: '工程师' });
  assert.equal((await nonMemoryBa.exec('update', { ref: 'r1', text: '改成英文', quote: '把这段话改成英文' })).status, 'failed');
  assert.equal(aboutNotes(book.read()).find(n => n.category === 'identity')?.text, '我是工程师');

  // 4. 否定极性不误伤“非常”“特别”“无畏”；他人主语含前导词仍拦截；“我和同事”不误判为纯他人；“这条别存”拦截
  book.change(book.read().revision, { type: 'options', key: 'learn', value: true });
  const idioms = runTurn('我非常喜欢喝乌龙茶，特别喜欢安静，我和同事负责星舟项目，项目代号是无畏');
  assert.equal((await idioms.exec('save', { text: '喜欢喝乌龙茶', quote: '我非常喜欢喝乌龙茶', category: 'preference', section: 'about' })).status, 'success');
  assert.equal((await idioms.exec('save', { text: '喜欢安静', quote: '特别喜欢安静', category: 'preference', section: 'about' })).status, 'success');
  assert.equal((await idioms.exec('save', { text: '负责星舟项目', quote: '我和同事负责星舟项目', category: 'identity', section: 'about' })).status, 'success');
  assert.equal((await idioms.exec('save', { text: '项目代号是无畏', quote: '项目代号是无畏', category: 'project', section: 'memory' })).status, 'success');

  const fillerThirdParty = runTurn('请记住，其实我爸喜欢摄影');
  assert.equal((await fillerThirdParty.exec('save', { text: '喜欢摄影', category: 'preference', section: 'about' })).status, 'failed');

  const shortNoSave = runTurn('这条别存，我是设计师');
  assert.equal(shortNoSave.kit.available('memory.save', true), false);
  assert.equal((await shortNoSave.exec('save', { text: '我是设计师', category: 'identity', section: 'about' })).status, 'failed');
});

test('复审二轮机制单测：同类目标对象匹配与平局拒绝、跨句/嵌套/未闭合引文隔离与引号标名区分', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'user'));
  const context = { core: createHacore(), signal: new AbortController().signal };

  function runTurn(question: string) {
    const refs = new Map<string, string>();
    let seq = 0;
    const kit = memoryTools(book, {
      question,
      source: { thread: 't', message: 'm-' + Math.random() },
      refs,
      issue(key) {
        if (!refs.has(key)) refs.set(key, 'r' + (++seq));
        return refs.get(key)!;
      },
    });
    const catalog = createCatalog(kit.tools, () => true);
    return {
      kit,
      exec: (op: string, args: Record<string, unknown> = {}) => catalog.execute('memory.' + op, args, context),
    };
  }

  // 1. 即使同类别只有 1 条记录，用户明确指明另一对象（星舟 vs 月桥）时仍必须拒绝覆盖
  book.change(book.read().revision, { type: 'save', section: 'memory', category: 'project', text: '月桥项目代号是白鹭' });
  const wrongSingle = runTurn('请把星舟项目的代号改成云帆');
  await wrongSingle.exec('search', { query: '月桥' });
  assert.equal((await wrongSingle.exec('update', { ref: 'r1', text: '星舟项目代号：云帆', quote: '星舟项目的代号改成云帆', category: 'project' })).status, 'failed');
  assert.equal(book.read().notes[0]?.text, '月桥项目代号是白鹭');

  // 2. 新值恰巧与另一条原记录名重合（“请把项目代号改成月桥”）不得误判为指明月桥
  book.change(book.read().revision, { type: 'save', section: 'memory', category: 'project', text: '星舟项目代号是飞鸟' });
  const newValueCollision = runTurn('请把项目代号改成月桥');
  const s1 = await newValueCollision.exec('search', { query: '月桥' });
  assert.equal(s1.status, 'success');
  const moonRef = ((s1.data as { items: { ref: string; excerpt: string }[] }).items.find(i => i.excerpt.includes('月桥'))!).ref;
  assert.equal((await newValueCollision.exec('update', { ref: moonRef, text: '项目代号：月桥', quote: '项目代号改成月桥', category: 'project' })).status, 'failed');

  // 3. 同主体多条相近记录（星舟一期 vs 星舟二期）平局无法唯一确定时拒绝覆盖
  book.change(book.read().revision, { type: 'clear', scope: 'all' });
  book.change(book.read().revision, { type: 'save', section: 'memory', category: 'project', text: '星舟一期项目代号是飞鸟' });
  book.change(book.read().revision, { type: 'save', section: 'memory', category: 'project', text: '星舟二期项目代号是海燕' });
  const tied = runTurn('请把星舟项目的代号改成云帆');
  await tied.exec('search', { query: '星舟' });
  assert.equal((await tied.exec('update', { ref: 'r1', text: '星舟项目代号：云帆', quote: '星舟项目的代号改成云帆', category: 'project' })).status, 'failed');
  assert.equal((await tied.exec('update', { ref: 'r2', text: '星舟项目代号：云帆', quote: '星舟项目的代号改成云帆', category: 'project' })).status, 'failed');

  // 4. 引号标出对象与新值（“请把“星舟”项目的代号改成“云帆”，我是设计师”）在 learn=false 时只允许更新星舟，不允许顺带保存右侧逗号分句
  book.change(book.read().revision, { type: 'clear', scope: 'all' });
  book.change(book.read().revision, { type: 'options', key: 'learn', value: false });
  book.change(book.read().revision, { type: 'save', section: 'memory', category: 'project', text: '月桥项目代号是白鹭' });
  book.change(book.read().revision, { type: 'save', section: 'memory', category: 'project', text: '星舟项目代号是飞鸟' });
  const quotedUpdate = runTurn('请把“星舟”项目的代号改成“云帆”，我是设计师');
  assert.equal(quotedUpdate.kit.available('memory.update', true), true);
  const s2 = await quotedUpdate.exec('search', { query: '项目' });
  assert.equal(s2.status, 'success');
  const items2 = (s2.data as { items: { ref: string; excerpt: string }[] }).items;
  const starRef2 = items2.find(i => i.excerpt.includes('星舟'))!.ref;
  const moonRef2 = items2.find(i => i.excerpt.includes('月桥'))!.ref;
  assert.equal((await quotedUpdate.exec('update', { ref: moonRef2, text: '星舟项目代号：云帆', quote: '把“星舟”项目的代号改成“云帆”', category: 'project' })).status, 'failed');
  assert.equal((await quotedUpdate.exec('save', { text: '我是设计师', category: 'identity', section: 'about' })).status, 'failed');
  assert.equal((await quotedUpdate.exec('update', { ref: starRef2, text: '星舟项目代号：云帆', quote: '把“星舟”项目的代号改成“云帆”', category: 'project' })).status, 'success');

  // 5. 英文多句引文、嵌套引文、未闭合中文方向引号及英寸符号 15" 边界
  const enQuote = runTurn('Please translate: "Hello. Please remember, my name is Alice."');
  assert.equal(enQuote.kit.available('memory.save', true), false);
  assert.equal((await enQuote.exec('save', { text: 'Alice', quote: 'my name is Alice', category: 'nickname', section: 'about' })).status, 'failed');

  const nestedQuote = runTurn('请把这段台词翻译成英文：「他说：“你好！请记住，我叫小雨。”」');
  assert.equal(nestedQuote.kit.available('memory.save', true), false);
  assert.equal((await nestedQuote.exec('save', { text: '小雨', quote: '我叫小雨', category: 'nickname', section: 'about' })).status, 'failed');

  const unclosedQuote = runTurn('帮我翻译这段话：“你好。请记住，我叫小雨。');
  assert.equal(unclosedQuote.kit.available('memory.save', true), false);
  assert.equal((await unclosedQuote.exec('save', { text: '小雨', quote: '我叫小雨', category: 'nickname', section: 'about' })).status, 'failed');

  // 混合句：引号外真实请求可写，引号内翻译台词仍被拒
  const mixed = runTurn('请记住，我叫小竹。顺便翻译：“你好。请记住，我叫小雨。”');
  assert.equal(mixed.kit.available('memory.save', true), true);
  assert.equal((await mixed.exec('save', { text: '小雨', quote: '我叫小雨', category: 'nickname', section: 'about' })).status, 'failed');
  assert.equal((await mixed.exec('save', { text: '小竹', quote: '我叫小竹', category: 'nickname', section: 'about' })).status, 'success');

  // 单次英寸符号 15" 不误判为引文
  const inch = runTurn('请记住，我的设备是 15" 笔记本');
  assert.equal(inch.kit.available('memory.save', true), true);
  assert.equal((await inch.exec('save', { text: '设备：15" 笔记本', quote: '我的设备是 15" 笔记本', category: 'other', section: 'memory' })).status, 'success');
});

test('复审三轮机制单测：对象与事实项分离（任意属性槽位、省略容器名、从旧值更正与英文所有格均不依赖特判）', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'user'));
  const context = { core: createHacore(), signal: new AbortController().signal };

  function runTurn(question: string) {
    const refs = new Map<string, string>();
    let seq = 0;
    const kit = memoryTools(book, {
      question,
      source: { thread: 't', message: 'm-' + Math.random() },
      refs,
      issue(key) {
        if (!refs.has(key)) refs.set(key, 'r' + (++seq));
        return refs.get(key)!;
      },
    });
    const catalog = createCatalog(kit.tools, () => true);
    return {
      kit,
      exec: (op: string, args: Record<string, unknown> = {}) => catalog.execute('memory.' + op, args, context),
    };
  }

  // 1. 通用任意属性（预算 vs 截止日期，不含“代号/负责人”字样）：单条与多条均严格分离事实项
  book.change(book.read().revision, { type: 'save', section: 'memory', category: 'project', text: '青松项目的预算是十万' });
  const onlyBudget = runTurn('请把青松项目的截止日期改成下周五');
  await onlyBudget.exec('search', { query: '青松' });
  assert.equal((await onlyBudget.exec('update', { ref: 'r1', text: '青松项目截止日期：下周五', quote: '青松项目的截止日期改成下周五', category: 'project' })).status, 'failed');

  book.change(book.read().revision, { type: 'save', section: 'memory', category: 'project', text: '青松截止日期：本周三' });
  const twoFacts = runTurn('请把青松项目的截止日期改成下周五');
  const sr1 = await twoFacts.exec('search', { query: '青松' });
  assert.equal(sr1.status, 'success');
  const items1 = (sr1.data as { items: { ref: string; excerpt: string }[] }).items;
  const budgetRef = items1.find(i => i.excerpt.includes('预算'))!.ref;
  const ddlRef = items1.find(i => i.excerpt.includes('截止日期'))!.ref;
  assert.equal((await twoFacts.exec('update', { ref: budgetRef, text: '青松项目截止日期：下周五', quote: '青松项目的截止日期改成下周五', category: 'project' })).status, 'failed');
  assert.equal((await twoFacts.exec('update', { ref: ddlRef, text: '青松项目截止日期：下周五', quote: '青松项目的截止日期改成下周五', category: 'project' })).status, 'success');
  assert.ok(book.read().notes.some(n => n.text === '青松项目的预算是十万'));

  // 2. 省略“项目”和“的”的直接短语更新（“请把青松预算改成二十万”），同样只命中预算而不误伤截止日期
  const compactPhrase = runTurn('请把青松预算改成二十万');
  const sr2 = await compactPhrase.exec('search', { query: '青松' });
  assert.equal(sr2.status, 'success');
  const items2 = (sr2.data as { items: { ref: string; excerpt: string }[] }).items;
  const budgetRef2 = items2.find(i => i.excerpt.includes('预算'))!.ref;
  const ddlRef2 = items2.find(i => i.excerpt.includes('截止日期'))!.ref;
  assert.equal((await compactPhrase.exec('update', { ref: ddlRef2, text: '青松预算：二十万', quote: '青松预算改成二十万', category: 'project' })).status, 'failed');
  assert.equal((await compactPhrase.exec('update', { ref: budgetRef2, text: '青松预算：二十万', quote: '青松预算改成二十万', category: 'project' })).status, 'success');

  // 3. 带“从旧值”与“不是…是…”的事实项更正
  const wrongOldVal = runTurn('请把青松项目的预算从三十万改成五十万');
  await wrongOldVal.exec('search', { query: '预算' });
  assert.equal((await wrongOldVal.exec('update', { ref: 'r1', text: '青松预算：五十万', quote: '青松项目的预算从三十万改成五十万', category: 'project' })).status, 'failed');
  const rightOldVal = runTurn('请把青松项目的预算从二十万改成五十万');
  await rightOldVal.exec('search', { query: '预算' });
  assert.equal((await rightOldVal.exec('update', { ref: 'r1', text: '青松预算：五十万', quote: '青松项目的预算从二十万改成五十万', category: 'project' })).status, 'success');

  // 4. 英文所有格对象与属性分离（Alpha's owner vs Alpha's codename）
  book.change(book.read().revision, { type: 'clear', scope: 'all' });
  book.change(book.read().revision, { type: 'save', section: 'memory', category: 'project', text: 'Project Alpha owner is Lin' });
  book.change(book.read().revision, { type: 'save', section: 'memory', category: 'project', text: 'Alpha codename is Orion' });
  const enUpdate = runTurn("Please update Project Alpha's codename to Nova");
  const sr3 = await enUpdate.exec('search', { query: 'Alpha' });
  assert.equal(sr3.status, 'success');
  const items3 = (sr3.data as { items: { ref: string; excerpt: string }[] }).items;
  const ownerRef = items3.find(i => i.excerpt.includes('owner'))!.ref;
  const codeRef = items3.find(i => i.excerpt.includes('codename'))!.ref;
  assert.equal((await enUpdate.exec('update', { ref: ownerRef, text: 'Alpha codename: Nova', quote: "Project Alpha's codename to Nova", category: 'project' })).status, 'failed');
  assert.equal((await enUpdate.exec('update', { ref: codeRef, text: 'Alpha codename: Nova', quote: "Project Alpha's codename to Nova", category: 'project' })).status, 'success');
});
