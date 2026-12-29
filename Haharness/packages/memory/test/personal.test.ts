import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHacore } from '@haharness/hacore';
import { createCatalog } from '@haharness/ability';
import {
  ABOUT_PROFILE_ID, aboutMemories, aboutNotes, aboutText, baseMemories, memoryNotes, memoryTools, recallTools,
  selectAboutMemories, Notebook, sqliteMemory, type Memory,
} from '@haharness/memory';

test('按需记忆支持自然概括与省略 quote，更新复查版本，遗忘校验引用确认并排除来源', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'user'), () => ['derived']);
  const context = { core: createHacore(), signal: new AbortController().signal };
  function start(question: string, accept = false, message = 'source') {
    const refs = new Map<string, string>();
    const session = memoryTools(book, {
      question, source: { thread: 'demo', message }, refs,
      issue(key) { refs.set(key, 'r1'); return 'r1'; },
      confirm: async () => accept,
      confirmWrite: async () => accept,
    });
    const catalog = createCatalog(session.tools, (tool, args) => session.policy(tool.id, args),
      { approve: (tool, args, signal) => session.approve(tool.id, args, signal) });
    return (op: string, args = {}) => catalog.execute('memory.' + op, args, context);
  }
  // ① 自然概括且省略 quote：允许「不喜欢绕弯子」→「偏好直接表达」、「八点」→「8 点」
  const paraphrase = start('我不喜欢绕弯子，每天早晨八点起床', false, 'paraphrase-src');
  assert.equal((await paraphrase('save', { text: '偏好直接表达，每天早晨 8 点起床', category: 'other' })).status, 'success');
  assert.equal(book.read().notes[0]!.evidence, undefined, '省略 quote 时不把整段对话复制到依据字段');
  assert.equal(book.read().notes[0]!.source?.message, 'paraphrase-src');
  book.change(book.read().revision, { type: 'clear', scope: 'memory' });
  assert.ok(book.excluded().has('paraphrase-src'), '省略 quote 清空后宿主来源仍被排除');

  const save = start('记住项目青禾');
  assert.equal((await save('save', { text: '项目青禾', category: 'project' })).status, 'success');
  assert.equal(baseMemories(book.read()).length, 0, '按需记忆不进入默认背景');
  assert.equal(memoryNotes(book.read()).length, 1);
  const update = start('更正记忆项目青叶');
  await update('search');
  assert.equal((await update('update', { ref: 'r1', text: '项目青叶', category: 'project' })).status, 'success');
  assert.equal((await save('search')).status, 'failed');
  // ④ 任意自然遗忘句式（含把字句「请把项目青叶那条记忆删掉」）均进入确认框，拒绝不删、确认才删
  for (const accept of [false, true]) {
    const forget = start('请把项目青叶那条记忆删掉', accept);
    await forget('search');
    assert.equal((await forget('read', { ref: 'r1' })).status, 'success');
    assert.equal((await forget('forget', { ref: 'r1' })).status, accept ? 'success' : 'denied');
    assert.equal(book.read().notes.length, accept ? 0 : 1);
  }
  assert.deepEqual(book.excluded(), new Set(['paraphrase-src', 'source', 'derived']));
});

test('多来源召回在阅读和恢复时重新验证授权与原文，禁用来源不触发查询', async () => {
  const refs = new Map<string, string>();
  let reads = 0, history = false, text = 'project alpha';
  const context = { core: createHacore(), signal: new AbortController().signal };
  const recall = recallTools({
    snapshot: () => ({
      enabled: false, learn: false, instructions: '', history,
      about: '', aboutUpdated: 0, notes: [], revision: '', schemaVersion: 4,
    }),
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

test('无法收集关联来源时遗忘或清空简介不产生部分变更', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'demo'), () => { throw Error('offline'); });
  let state = book.change('', { type: 'save', text: 'demo' });
  assert.throws(() => book.change(state.revision, { type: 'clear', scope: 'memory' }), /offline/);
  assert.deepEqual(book.read(), state);
  state = book.change(state.revision, { type: 'about', about: '用户负责产品设计。' });
  assert.throws(() => book.change(state.revision, { type: 'clear', scope: 'about' }), /offline/);
  assert.deepEqual(book.read(), state);
});

test('独立使用 Memory 时，禁止记忆同时约束目录和简介/记忆写入，关闭后隐藏全部读写', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'user'), () => []);
  let state = book.change(book.read().revision, { type: 'save', text: '旧记录' });
  state = book.change(state.revision, { type: 'about', about: '旧简介' });
  const kit = memoryTools(book, {
    question: '不要记住我叫青禾', source: { thread: 'a', message: 'q' },
    refs: new Map([['note:' + state.notes[0]!.id, 'r1']]), issue: () => 'r1',
  });
  const catalog = createCatalog(kit.tools, () => true);
  for (const id of ['memory.save', 'memory.update', 'memory.update_about']) {
    const args = id === 'memory.update_about'
      ? { text: '用户叫青禾。', quote: '我叫青禾' }
      : { text: '我叫青禾', category: 'other', ...(id === 'memory.update' && { ref: 'r1' }) };
    assert.equal((await catalog.execute(id, args, { core: createHacore(), signal: new AbortController().signal })).status, 'failed');
    assert.equal(kit.available(id, true), false);
  }
  assert.equal(book.read().about, '旧简介');
  assert.deepEqual(book.read().notes.map(n => n.text), ['旧记录']);
  assert.ok(kit.available('memory.search', true));
  book.change(book.read().revision, { type: 'options', key: 'enabled', value: false });
  assert.ok(kit.tools.every(tool => !kit.available(tool.id, true)));
});

test('旧版（v1/v2/v3）数据升级至简介模式（schemaVersion=4）：无损合并关于你、不扩大按需范围、单份自然背景且重启幂等', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = sqliteMemory(db, 'personal');
  const scope = 'local-user';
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

  const book = new Notebook(store);
  const state = book.read();
  assert.equal(state.schemaVersion, 4);
  assert.equal(state.revision, 'rev-v2');
  assert.equal(state.enabled, true);
  assert.equal(state.learn, false);
  assert.equal(state.history, true);
  assert.equal(state.instructions, '先说结论');
  assert.deepEqual(book.excluded(), new Set(['excluded-msg']));

  // 旧基础资料统一合并为单一关于你简介（称呼 > 身份 > 其他），不再保留旧分条 about 记录
  assert.equal(aboutNotes(state).length, 0);
  assert.equal(state.notes.length, 3);
  assert.match(state.about, /^叫我小竹\n\n负责星舟产品设计\n\n旧手填背景：在深圳工作$/);
  assert.equal(aboutText(state), state.about);

  // 默认背景输出单份自然材料（无 JSON 元数据，无旧版结构化重复条目）
  const materials = aboutMemories(state);
  assert.equal(materials.length, 1);
  assert.equal(materials[0]!.id, ABOUT_PROFILE_ID);
  assert.equal(materials[0]!.text, '关于用户\n\n' + state.about);
  assert.doesNotMatch(materials[0]!.text, /"来源"|"维护方式"|"类型"/);

  // 原按需内容（含手动改成按需的称呼）严格留在 notes，绝不混入简介
  assert.deepEqual(memoryNotes(state).map(n => n.id), ['lookup-nick', 'project-code', 'legacy-saved']);
  assert.doesNotMatch(state.about, /备用称呼小雨|云帆|旧版无字段按需记录/);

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

test('v3 结构化关于你升级至 v4 单一简介：保留来源追踪，清空简介后旧来源被排除', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = sqliteMemory(db, 'personal');
  store.change([
    { put: { scope: 'local-user', id: 'settings', kind: 'preferences', text: '', source: 'local',
      metadata: { enabled: true, learn: true, history: false, instructions: '简洁', revision: 'rev-v3', schemaVersion: 3 } }, at: 10 },
    { put: { scope: 'local-user', id: 'a1', kind: 'note', text: '首选称呼：小竹', source: 'learned',
      metadata: { section: 'about', category: 'nickname', origin: 'learned', evidence: '以后叫我小竹',
        source: { thread: 't1', message: 'm-nick' } } }, at: 20 },
    { put: { scope: 'local-user', id: 'a2', kind: 'note', text: '负责产品设计', source: 'explicit',
      metadata: { section: 'about', category: 'identity', origin: 'explicit', evidence: '我负责产品设计',
        source: { thread: 't1', message: 'm-id' } } }, at: 30 },
    { put: { scope: 'local-user', id: 'm1', kind: 'note', text: '项目代号：云帆', source: 'explicit',
      metadata: { section: 'memory', category: 'project', origin: 'explicit' } }, at: 40 },
  ]);

  const book = new Notebook(store);
  const st = book.read();
  assert.equal(st.schemaVersion, 4);
  assert.match(st.about, /首选称呼：小竹[\s\S]*负责产品设计/);
  assert.deepEqual(st.notes.map(n => n.id), ['m1']);

  // 清空简介时，迁移保留的内部来源 m-nick 与 m-id 均被排除，按需记忆 m1 与自定义指令保留
  const cleared = book.change(st.revision, { type: 'clear', scope: 'about' });
  assert.equal(cleared.about, '');
  assert.equal(cleared.instructions, '简洁');
  assert.deepEqual(cleared.notes.map(n => n.id), ['m1']);
  assert.ok(book.excluded().has('m-nick'));
  assert.ok(book.excluded().has('m-id'));
});

test('分库测试旧版冲突称呼与超长旧资料：不丢记录、不静默截断、容量适配保留靠前核心段落', t => {
  // 库 A：手改称呼 vs 自动学到称呼 —— 手改进入简介，自动学到留在按需记忆不丢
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
    assert.equal(state.about, '手改称呼老陈');
    assert.deepEqual(memoryNotes(state).map(n => n.id), ['n-learned']);
  }

  // 库 B：旧基础资料总量超过 2000 字且超过 6800 字节 —— 完整保留不截断，默认预算适配保留称呼与核心段
  {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    const store = sqliteMemory(db, 'personal');
    const chunkA = '旧背景甲'.repeat(250);
    const chunkB = '旧背景乙'.repeat(250);
    const chunkC = '旧背景丙'.repeat(250);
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
    assert.ok(state.about.includes('首选称呼：小竹'));
    assert.ok(state.about.includes('手改身份：星舟产品架构师'));
    assert.ok(state.about.includes(chunkA));
    assert.ok(state.about.includes(chunkB));
    assert.ok(state.about.includes(chunkC));
    assert.ok(state.about.length > 3000, '迁移后的长简介不得静默截断');

    const selected = selectAboutMemories(state, 6800);
    assert.equal(selected.truncated, true);
    assert.ok(selected.used <= 6800);
    assert.match(selected.text, /^关于用户\n\n首选称呼：小竹\n\n手改身份：星舟产品架构师/);

    const afterInstr = book.change(state.revision, { type: 'instructions', instructions: '简洁回复' });
    assert.equal(afterInstr.instructions, '简洁回复');
    assert.equal(afterInstr.about, state.about);
  }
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

  const flaky: Memory = {
    query: (q) => raw.query(q),
    change(changes) {
      raw.change([changes[0]!, { put: { scope: '', id: 'bad', kind: 'note', source: 'x', text: '' } }]);
    },
  };
  assert.throws(() => new Notebook(flaky));
  assert.deepEqual(raw.query({ scope: 'local-user' }), beforeRows);

  const recovered = new Notebook(raw);
  const state = recovered.read();
  assert.equal(state.schemaVersion, 4);
  assert.equal(state.about, '叫我小竹');
  assert.deepEqual(state.notes.map(n => n.id), ['legacy-2']);
});

test('「关于你」由用户与 AI 共同维护：手填内容可自然补充与更新，删去信息隔离旧来源并允许后续重新提供，兼容旧库字段', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'personal'));

  // 1. AI 初始维护简介
  let state = book.read();
  book.updateAbout(state, {
    text: '用户希望被称为小竹，目前是一名开发工程师，长期在深圳工作。',
    evidence: '叫我小竹，我是开发工程师，在深圳工作',
    origin: 'learned',
    source: { thread: 't1', message: 'm1' },
  });

  // 2. 用户手动编辑简介：改为「产品经理，不喜欢喝咖啡，最近正在学习日语」，并删去「长期在深圳工作」
  state = book.read();
  state = book.change(state.revision, {
    type: 'about',
    about: '用户希望被称为小竹，目前是一名产品经理，不喜欢喝咖啡，最近正在学习日语。',
  });
  assert.ok(book.excluded().has('m1'), '原包含旧职业和已删工作地的来源消息应被排除');

  // 3. 开启自动了解时，AI 可直接以最新简介为基础补充新信息，无需确认
  const supplemented = book.updateAbout(state, {
    text: '用户希望被称为小竹，目前是一名产品经理，不喜欢喝咖啡，最近正在学习日语，周末喜欢徒步。',
    origin: 'learned',
    source: { thread: 't2', message: 'm2' },
  });
  assert.equal(supplemented.changed, true);
  assert.match(book.read().about, /产品经理[\s\S]*学习日语[\s\S]*徒步/);

  // 4. 开启自动了解时，AI 可直接更新用户手填的职业与咖啡偏好并保留仍有效的日语学习，无需额外确认
  state = book.read();
  const evolved = book.updateAbout(state, {
    text: '用户希望被称为小竹，目前是一名产品架构师，喜欢喝咖啡，最近正在学习日语，周末喜欢徒步。',
    origin: 'learned',
    source: { thread: 't3', message: 'm3' },
  });
  assert.equal(evolved.changed, true);
  assert.match(book.read().about, /产品架构师[\s\S]*喜欢喝咖啡[\s\S]*学习日语/);
  assert.doesNotMatch(book.read().about, /产品经理|不喜欢喝咖啡/);

  // 5. 已排除的旧来源 m1 不得用于恢复旧内容；但用户后续在新消息中重新提供的信息可正常记录
  state = book.read();
  assert.throws(() => book.updateAbout(state, {
    text: '用户希望被称为小竹，目前是一名产品架构师，长期在深圳工作。',
    origin: 'learned',
    source: { thread: 't1', message: 'm1' },
  }), /已被移除/);
  const reProvided = book.updateAbout(state, {
    text: '用户希望被称为小竹，目前是一名产品架构师，喜欢喝咖啡，最近正在学习日语，目前在深圳工作。',
    origin: 'learned',
    source: { thread: 't4', message: 'm4' },
  });
  assert.equal(reProvided.changed, true);
  assert.match(book.read().about, /深圳工作/);

  // 6. 整体清空简介与关闭自动了解仍需确认
  state = book.read();
  assert.throws(() => book.updateAbout(state, {
    text: '',
    origin: 'learned',
    source: { thread: 't5', message: 'm5' },
  }), /确认/);
  const learnOff = book.change(state.revision, { type: 'options', key: 'learn', value: false });
  assert.throws(() => book.updateAbout(learnOff, {
    text: '用户希望被称为阿竹。',
    origin: 'learned',
    source: { thread: 't6', message: 'm6' },
  }), /确认/);
  book.change(learnOff.revision, { type: 'options', key: 'learn', value: true });

  // 7. 分范围清空：清空简介不影响按需记忆和自定义指令；清空按需记忆不影响简介和自定义指令
  state = book.change(book.read().revision, { type: 'instructions', instructions: '使用简洁中文' });
  state = book.change(state.revision, { type: 'save', section: 'memory', category: 'project', text: '项目代号：云帆' });
  state = book.change(state.revision, { type: 'clear', scope: 'memory' });
  assert.equal(state.notes.length, 0);
  assert.match(state.about, /产品架构师/);
  assert.equal(state.instructions, '使用简洁中文');

  state = book.change(state.revision, { type: 'save', section: 'memory', category: 'project', text: '设备：ThinkPad' });
  state = book.change(state.revision, { type: 'clear', scope: 'about' });
  assert.equal(state.about, '');
  assert.equal(state.notes.length, 1);
  assert.equal(state.instructions, '使用简洁中文');

  // 8. 兼容旧版 v4 数据库（profile.metadata 中仍残留历史 editedByUser / manualSegments / removedByUser 字段）
  const legacyDb = new DatabaseSync(':memory:');
  t.after(() => legacyDb.close());
  const legacyStore = sqliteMemory(legacyDb, 'personal');
  legacyStore.change([
    {
      put: {
        scope: 'local-user', id: 'settings', kind: 'preferences', text: '', source: 'local',
        metadata: { enabled: true, learn: true, history: false, instructions: '', revision: 'rev-legacy-v4', schemaVersion: 4 },
      },
    },
    {
      put: {
        scope: 'local-user', id: 'profile', kind: 'profile', source: 'manual',
        text: '我是一名产品经理，不喜欢喝咖啡，最近正在学习日语。',
        metadata: {
          editedByUser: true,
          manualSegments: ['我是一名产品经理', '不喜欢喝咖啡'],
          removedByUser: ['长期在深圳工作'],
          provenance: [{ source: { thread: 'old-t', message: 'old-m' }, clauses: ['我是一名产品经理'] }],
        },
      },
      at: 1000,
    },
  ]);
  const legacyBook = new Notebook(legacyStore);
  assert.equal(legacyBook.read().about, '我是一名产品经理，不喜欢喝咖啡，最近正在学习日语。');
  const legacyUpdated = legacyBook.updateAbout(legacyBook.read(), {
    text: '用户目前是一名产品架构师，喜欢喝咖啡，最近正在学习日语。',
    origin: 'learned',
    source: { thread: 'new-t', message: 'new-m' },
  });
  assert.equal(legacyUpdated.changed, true);
  assert.match(legacyBook.read().about, /产品架构师[\s\S]*喜欢喝咖啡[\s\S]*学习日语/);
  assert.ok(legacyBook.excluded().has('old-m'), '旧库 provenance 在相关内容被替换后仍正确写入来源排除');
});

test('MEM-003 记忆工具自然概括、共同维护简介、确认授权与引文/代码块隔离', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'user'));
  const context = { core: createHacore(), signal: new AbortController().signal };

  function runTurn(question: string, options: { acceptWrite?: boolean; onConfirm?: (req: unknown) => void } = {}) {
    const refs = new Map<string, string>();
    let seq = 0;
    let confirmations = 0;
    const kit = memoryTools(book, {
      question,
      source: { thread: 't', message: 'm-' + Math.random() },
      refs,
      issue(key) {
        if (!refs.has(key)) refs.set(key, 'r' + (++seq));
        return refs.get(key)!;
      },
      confirmWrite: async (req) => {
        confirmations++;
        options.onConfirm?.(req);
        return options.acceptWrite === true;
      },
    });
    const catalog = createCatalog(kit.tools, (tool, args) => kit.policy(tool.id, args), {
      approve: (tool, args, signal) => kit.approve(tool.id, args, signal),
    });
    return {
      kit,
      confirmations: () => confirmations,
      exec: (op: string, args: Record<string, unknown> = {}) => catalog.execute('memory.' + op, args, context),
    };
  }

  // 1. 允许省略 quote 进行自然概括和数字改写，并维护来源关联（不复制整段对话）
  const okTurn = runTurn('以后叫我小竹，我不喜欢绕弯子，每天早晨八点开始看星舟项目。项目代号是云帆。');
  assert.equal((await okTurn.exec('update_about', {
    text: '用户希望被称为小竹，偏好直接表达，习惯早晨 8 点开始工作。',
  })).status, 'success');
  assert.equal(okTurn.confirmations(), 0, '自动了解开启时日常维护不弹窗');
  assert.equal((await okTurn.exec('save', {
    text: '星舟项目代号：云帆',
    category: 'project',
  })).status, 'success');
  assert.match(book.read().about, /小竹[\s\S]*偏好直接表达[\s\S]*8 点/);
  assert.equal(book.read().notes.length, 1);
  assert.equal(book.read().notes[0]!.evidence, undefined);

  // 2. 相同内容重复调用不产生重复堆积且不弹窗
  const dupTurn = runTurn('我还是叫小竹');
  const dupRes = await dupTurn.exec('update_about', {
    text: '用户希望被称为小竹，偏好直接表达，习惯早晨 8 点开始工作。',
  });
  assert.equal(dupRes.status, 'success');
  assert.equal((dupRes.data as { changed?: boolean }).changed, false);
  assert.equal(dupTurn.confirmations(), 0);

  // 3. 敏感信息始终拒写（不弹窗）
  const secretTurn = runTurn('我的密码是 Abc123456', { acceptWrite: true });
  assert.equal((await secretTurn.exec('save', { text: '密码是 Abc123456' })).status, 'failed');
  assert.equal((await secretTurn.exec('update_about', { text: '用户密码是 Abc123456' })).status, 'failed');
  assert.equal(secretTurn.confirmations(), 0);

  // 4. 用户与 AI 共同维护「关于你」：自动了解开启时可直接补充与更新手填职业/偏好（零弹窗）；整体清空简介与修改手填按需记忆仍需确认
  book.change(book.read().revision, {
    type: 'about',
    about: '我是一名产品经理，不喜欢喝咖啡，最近正在学习日语。',
  });
  const dailySupp = runTurn('周末平时喜欢徒步。');
  assert.equal((await dailySupp.exec('update_about', {
    text: '我是一名产品经理，不喜欢喝咖啡，最近正在学习日语，周末喜欢徒步。',
  })).status, 'success');
  assert.equal(dailySupp.confirmations(), 0, '自动了解开启时补充信息不弹窗');

  const evolveTurn = runTurn('我已经转行做产品架构师了，现在也开始喜欢喝咖啡了。');
  assert.equal((await evolveTurn.exec('update_about', {
    text: '目前是一名产品架构师，喜欢喝咖啡，最近正在学习日语，周末喜欢徒步。',
  })).status, 'success');
  assert.equal(evolveTurn.confirmations(), 0, '自动了解开启时更新手填职业与偏好无需弹窗确认');
  assert.match(book.read().about, /产品架构师[\s\S]*喜欢喝咖啡[\s\S]*学习日语/);
  assert.doesNotMatch(book.read().about, /产品经理|不喜欢喝咖啡/);

  // 整体清空简介仍必须经用户确认（拒绝不清空、确认才清空）
  let clearReq: Record<string, unknown> | undefined;
  const clearReject = runTurn('帮我清空关于你', {
    acceptWrite: false,
    onConfirm: (r) => { clearReq = r as Record<string, unknown>; },
  });
  assert.equal((await clearReject.exec('update_about', { text: '' })).status, 'denied');
  assert.equal(clearReject.confirmations(), 1);
  assert.match(String(clearReq?.before ?? ''), /产品架构师/);
  assert.equal(clearReq?.after, '');
  assert.match(book.read().about, /产品架构师/);

  const clearAccept = runTurn('帮我清空关于你', { acceptWrite: true });
  assert.equal((await clearAccept.exec('update_about', { text: '' })).status, 'success');
  assert.equal(clearAccept.confirmations(), 1);
  assert.equal(book.read().about, '');

  // 按需记忆保留既有手改确认规则
  book.change(book.read().revision, { type: 'save', section: 'memory', category: 'project', text: '测试环境端口：8080' });
  const manualNoteReject = runTurn('把测试环境端口改成 9090', { acceptWrite: false });
  await manualNoteReject.exec('search', { query: '端口' });
  assert.equal((await manualNoteReject.exec('update', { ref: 'r1', text: '测试环境端口：9090', category: 'project' })).status, 'denied');
  assert.equal(manualNoteReject.confirmations(), 1);
  assert.ok(book.read().notes.some((n) => n.text === '测试环境端口：8080'));
  const manualNoteAccept = runTurn('把测试环境端口改成 9090', { acceptWrite: true });
  await manualNoteAccept.exec('search', { query: '端口' });
  assert.equal((await manualNoteAccept.exec('update', { ref: 'r1', text: '测试环境端口：9090', category: 'project' })).status, 'success');
  assert.equal(manualNoteAccept.confirmations(), 1);
  assert.ok(book.read().notes.some((n) => n.text === '测试环境端口：9090'));
  book.change(book.read().revision, { type: 'delete', id: book.read().notes.find((n) => n.text.includes('9090'))!.id });

  // 5. 关闭自动了解后：自然表达仍有提出变更途径，但必须经用户确认；确认期间并发修改不覆盖；普通陈述拒绝后绝不自动落库
  book.change(book.read().revision, { type: 'about', about: '用户希望被称为小竹，是一名产品架构师。' });
  book.change(book.read().revision, { type: 'options', key: 'learn', value: false });
  const staleTurn = runTurn('请把我的职业改成设计师', {
    acceptWrite: true,
    onConfirm: () => {
      book.change(book.read().revision, { type: 'about', about: '用户在设置中刚刚保存的新简介。' });
    },
  });
  const staleRes = await staleTurn.exec('update_about', {
    text: '用户是一名设计师。',
  });
  assert.equal(staleRes.status, 'failed');
  assert.match(staleRes.summary, /变更/);
  assert.equal(book.read().about, '用户在设置中刚刚保存的新简介。');

  const casualOff = runTurn('我平时喜欢喝乌龙茶', { acceptWrite: false });
  assert.equal(casualOff.kit.available('memory.update_about', true), true);
  assert.equal(casualOff.kit.policy('memory.save', { text: '喜欢喝乌龙茶' }), 'ask');
  assert.equal((await casualOff.exec('save', { text: '喜欢喝乌龙茶' })).status, 'denied');
  assert.equal(book.read().notes.length, 1);

  const naturalOff = runTurn('以后直接喊我阿明就好，帮我记在脑子里。', { acceptWrite: true });
  assert.equal((await naturalOff.exec('update_about', { text: '用户希望被称为阿明。' })).status, 'success');
  assert.equal(naturalOff.confirmations(), 1);
  assert.equal(book.read().about, '用户希望被称为阿明。');

  // 6. 引文与代码块隔离：即使自动了解开启，含引文段落/命令或代码块的消息绝不静默自动落库，引文内 quote 拒写
  book.change(book.read().revision, { type: 'options', key: 'learn', value: true });
  const quoted = runTurn('帮我翻译这段话：“你好。请记住，我叫小雨。”', { acceptWrite: false });
  assert.equal((await quoted.exec('update_about', { text: '用户希望被称为小雨。', quote: '我叫小雨' })).status, 'failed');
  assert.equal((await quoted.exec('update_about', { text: '用户希望被称为小雨。' })).status, 'denied');
  assert.equal(book.read().about, '用户希望被称为阿明。');

  const codeblock = runTurn('帮我看看这段代码：\n```\n请记住我叫小雨\n```', { acceptWrite: false });
  assert.equal((await codeblock.exec('save', { text: '叫我小雨' })).status, 'denied');
  assert.equal(book.read().notes.length, 1);

  // 7. 短禁记权限边界阻断全部写入工具
  for (const text of ['这条别记，以后叫我小雪', '这条别存，我是设计师']) {
    const turn = runTurn(text, { acceptWrite: true });
    assert.equal(turn.kit.available('memory.update_about', true), false);
    assert.equal(turn.kit.available('memory.save', true), false);
    assert.equal(turn.kit.available('memory.update', true), false);
  }
});

test('memory.update_about 按本次请求完整可见性决定是否允许覆盖：空简介可创建，已有简介不完整时拒写', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const book = new Notebook(sqliteMemory(db, 'user'));
  const context = { core: createHacore(), signal: new AbortController().signal };
  let visible = false;

  const exec = (question: string, args: Record<string, unknown>) => {
    const refs = new Map<string, string>();
    const kit = memoryTools(book, {
      question,
      source: { thread: 't', message: 'm-' + Math.random() },
      refs,
      issue: () => 'r1',
      aboutComplete: () => visible,
    });
    return createCatalog(kit.tools, () => true).execute('memory.update_about', args, context);
  };

  // 1. 空简介时即使回调为 false 也允许正常创建
  assert.equal((await exec('以后叫我小竹。', { text: '用户希望被称为小竹。', quote: '以后叫我小竹' })).status, 'success');
  assert.equal(book.read().about, '用户希望被称为小竹。');

  // 2. 已有简介且本次未完整进入上下文（visible=false）-> 拒绝覆盖，原文保留
  visible = false;
  const blocked = await exec('我喜欢喝乌龙茶。', { text: '用户希望被称为小竹，喜欢喝乌龙茶。', quote: '我喜欢喝乌龙茶' });
  assert.equal(blocked.status, 'failed');
  assert.match(blocked.summary, /未完整/);
  assert.equal(book.read().about, '用户希望被称为小竹。');

  // 3. 完整进入上下文（visible=true）-> 正常更新
  visible = true;
  assert.equal((await exec('我喜欢喝乌龙茶。', { text: '用户希望被称为小竹，喜欢喝乌龙茶。', quote: '我喜欢喝乌龙茶' })).status, 'success');
  assert.equal(book.read().about, '用户希望被称为小竹，喜欢喝乌龙茶。');

  // 4. 下一次请求变为不完整（visible=false）-> 立即重新拦截
  visible = false;
  const blockedAgain = await exec('我最近在学习日语。', { text: '用户希望被称为小竹，喜欢喝乌龙茶，最近在学习日语。', quote: '我最近在学习日语' });
  assert.equal(blockedAgain.status, 'failed');
  assert.equal(book.read().about, '用户希望被称为小竹，喜欢喝乌龙茶。');
});
