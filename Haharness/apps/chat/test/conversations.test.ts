import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sqliteMemory } from '@haharness/memory';
import { createHacore } from '@haharness/hacore';
import { generateText, ModelError, OutputLimitError } from '@haharness/model';
import { Conversations } from '@haharness/chat/conversations';

function fixture(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'conversations-'));
  const path = join(folder, 'db');
  const core = createHacore();
  let chats: Conversations | undefined;
  t.after(() => { chats?.close(); rmSync(folder, { recursive: true }); });
  const open = () => {
    chats?.close();
    chats = new Conversations(path, () => core);
    return chats;
  };
  return { core, path, open };
}

const noop = () => {};
const send = (db: Conversations, question: string, id = 'A') =>
  db.ask(id, { type: 'send', question }, noop, noop);

test('旧 JSON 迁移只执行一次，历史编辑覆盖后删除后续，失败重生成保留原文', async (t) => {
  const { core, path, open } = fixture(t);
  const old = new DatabaseSync(path);
  old.exec('CREATE TABLE threads (id TEXT, title TEXT, updated INTEGER, turns TEXT)');
  old.prepare('INSERT INTO threads VALUES (?,?,?,?)').run('A', '自定义标题', 10, JSON.stringify([
    { question: 'Q1', answer: 'A1', status: 'complete' },
    { question: 'Q2', answer: 'A2', status: 'stopped' },
    { question: 'Q3', answer: '', status: 'error', error: '出错' },
  ]));
  old.close();
  const db = open();
  const first = db.list()[0]!;
  assert.equal(first.messages.length, 6);
  assert.equal(first.messages[5]!.error, '出错');
  const target = first.messages[0]!.id;
  core.register(generateText, () => { throw new ModelError('失败'); });
  const result = await db.ask('A', { type: 'regenerate', target }, noop, noop);
  assert.match(result.notice!, /保留/);
  assert.deepEqual(db.list(), [first]);
  const requests: string[][] = [];
  core.replace(generateText, ({ messages }) => {
    requests.push(messages.filter((m) => m.role !== 'system').map((m) => m.content));
    return { text: 'new', model: 'offline' };
  });
  await db.ask('A', { type: 'edit', question: 'edited', target }, noop, noop);
  const after = open();
  const thread = after.list()[0]!;
  assert.equal(thread.title, first.title);
  assert.deepEqual(thread.messages.map((m) => m.content), ['edited', 'new']);
  assert.equal(thread.messages[1]!.parent, target);
  await after.ask('A', { type: 'regenerate', target }, noop, noop);
  await send(after, 'Q4');
  assert.deepEqual(requests, [['edited'], ['edited'], ['edited', 'new', 'Q4']]);
  after.remove('A');
  assert.deepEqual(open().list(), []);
});

test('错误重试、截断续写只更新同一回答，下一轮仅带完整结果', async (t) => {
  const { core, open } = fixture(t);
  const requests: string[][] = [];
  core.register(generateText, ({ messages, onDelta }) => {
    requests.push(messages.filter((m) => m.role !== 'system').map((m) => m.content));
    if (requests.length === 1) throw new ModelError('失败');
    if (requests.length === 2) {
      onDelta?.('已完成部分');
      throw new OutputLimitError('截断');
    }
    return { text: '已完成部分和续写', model: 'offline', totalTokens: 15 };
  });
  const db = open();
  const { thread } = await send(db, '问题');
  const target = thread.messages[0]!.id;
  const retry = await db.ask('A', { type: 'retry', target }, noop, noop);
  assert.equal(retry.thread.messages[1]!.status, 'truncated');
  await db.ask('A', { type: 'continue', target }, noop, noop);
  const saved = db.list()[0]!;
  assert.equal(saved.messages.length, 2);
  assert.equal(saved.messages[1]!.id, thread.messages[1]!.id);
  assert.equal(saved.messages[1]!.totalTokens, 15);
  await send(db, '继续讨论');
  assert.deepEqual(requests.slice(0, 2), [['问题'], ['问题']]);
  assert.deepEqual(requests[2]!.slice(0, 2), ['问题', '已完成部分']);
  assert.deepEqual(requests[3], ['问题', '已完成部分和续写', '继续讨论']);
});

test('首段到达即可关闭；并发隔离、重启不发请求，恢复中断记录', async (t) => {
  const { core, open } = fixture(t);
  const ready = Promise.withResolvers<void>();
  let count = 0;
  core.register(generateText, async ({ onDelta, signal, messages }) => {
    if (++count === 1) {
      onDelta?.('片段');
      ready.resolve();
      await new Promise<void>((resolve) => signal!.addEventListener('abort', () => resolve()));
      throw new Error();
    }
    assert.equal(messages.length, 2);
    assert.equal(messages[0]?.role, 'system');
    return { model: 'offline', text: 'ok' };
  });
  const db = open();
  const running = send(db, 'Q');
  await ready.promise;
  assert.equal(db.list()[0]?.messages[1]?.status, 'generating');
  await assert.rejects(send(db, '重复'), /正在生成/);
  await send(db, 'other', 'B');
  const after = open();
  await running;
  const last = after.list().find((item) => item.id === 'A')!.messages[1]!;
  assert.equal(last.status, 'interrupted');
  assert.equal(last.content, '片段');
  assert.equal(count, 2);
  await send(after, '新问题');
});

test('续写失败再重试使用原续写请求，不重复问题或失败片段', async (t) => {
  const { core, open } = fixture(t);
  const requests: string[][] = [];
  core.register(generateText, ({ messages, onDelta }) => {
    requests.push(messages.filter((m) => m.role !== 'system').map((m) => m.content));
    if (requests.length === 1) {
      onDelta?.('开头');
      throw new OutputLimitError('截断');
    }
    if (requests.length === 2) {
      onDelta?.('网络中断前的内容');
      throw new ModelError('网络异常');
    }
    return { text: '结尾', model: 'offline' };
  });
  const db = open();
  const target = (await send(db, 'Q')).thread.messages[0]!.id;
  await db.ask('A', { type: 'continue', target }, noop, noop);
  const result = await open().ask('A', { type: 'retry', target }, noop, noop);
  assert.deepEqual(requests[1], requests[2]);
  assert.deepEqual(result.thread.messages.map((m) => m.content), ['Q', '开头结尾']);
});

test('旧库迁移中发现无效记录时回滚，旧表仍可修复并重新迁移', (t) => {
  const { open, path } = fixture(t);
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE threads (id TEXT, title TEXT, updated INTEGER, turns TEXT); " +
    "INSERT INTO threads VALUES ('A','一',10,'[]'),('B','二',20,'invalid')");
  old.close();
  assert.throws(open);
  const check = new DatabaseSync(path);
  assert.equal(check.prepare('SELECT * FROM threads').all().length, 2);
  assert.equal(check.prepare('SELECT * FROM memory_v1').all().length, 0);
  check.exec("UPDATE threads SET turns='[]' WHERE id='B'");
  check.close();
  assert.equal(open().list().length, 2);
});

test('历史回答重新生成成功后只剩新的回答，后续上下文不包含被替换的内容', async (t) => {
  const { core, open } = fixture(t);
  const calls: string[][] = [];
  core.register(generateText, ({ messages }) => {
    calls.push(messages.filter((m) => m.role !== 'system').map((m) => m.content));
    return { text: '回答' + calls.length, model: 'offline' };
  });
  const db = open();
  const target = (await send(db, '第一问')).thread.messages[0]!.id;
  await send(db, '第二问');
  await db.ask('A', { type: 'regenerate', target }, noop, noop);
  const after = open();
  assert.deepEqual(after.list()[0]!.messages.map((m) => m.content), ['第一问', '回答3']);
  await send(after, '追问');
  assert.deepEqual(calls.slice(2), [['第一问'], ['第一问', '回答3', '追问']]);
});

test('真实续写场景：短编号行跨多个增量重发时只展示和保存一次', async (t) => {
  const { core, open } = fixture(t);
  const prefix = '05：鸟语花香\n06：万';
  const parts = ['0', '6：', '万紫', '千红'];
  core.register(generateText, ({ messages, onDelta }) => {
    if (messages.length === 2) {
      onDelta?.(prefix);
      throw new OutputLimitError('截断');
    }
    for (const part of parts) onDelta?.(part);
    return { text: parts.join(''), model: 'offline' };
  });
  const db = open();
  const target = (await send(db, '列举成语')).thread.messages[0]!.id;
  let delta = '';
  await db.ask('A', { type: 'continue', target }, noop, (text) => { delta += text; });
  assert.equal(delta, '紫千红');
  assert.equal(open().list()[0]!.messages[1]!.content, prefix + delta);
});

test('裁剪按整轮，原文仍保留，超预算的必要内容不发送', async (t) => {
  const { core, open } = fixture(t);
  const sizes: number[] = [];
  core.register(generateText, ({ messages }) => {
    sizes.push(messages.length);
    return { model: 'offline', text: 'a'.repeat(15000) };
  });
  const db = open();
  await send(db, 'b'.repeat(15000));
  const result = await send(db, 'next');
  assert.equal(result.thread.messages.length, 4);
  assert.equal(result.thread.messages[3]!.omitted, 1);
  const large = await send(db, 'x'.repeat(35000));
  assert.match(large.thread.messages[5]!.error!, /预算/);
  assert.deepEqual(sizes, [2, 2]);
});

test('兼容旧笔记，读取不扩大外发范围，编辑简介后跨重启保留', async (t) => {
  const { core, path, open } = fixture(t);
  const old = new DatabaseSync(path);
  const store = sqliteMemory(old, 'personal');
  const scope = 'local-user';
  store.change([
    { put: { scope, id: 'a', kind: 'note', text: '旧基础资料', source: 'learned',
      metadata: { kind: 'about', origin: 'learned' } } },
    { put: { scope, id: 'b', kind: 'note', text: '旧私有内容', source: 'explicit',
      metadata: { kind: 'saved', origin: 'explicit', source: { thread: 'old', message: 'foo' } } } },
  ]);
  old.close();
  let prompt = '';
  core.register(generateText, ({ messages }) => {
    prompt = JSON.stringify(messages);
    return { text: '收到', model: 'fixture' };
  });
  const db = open();
  assert.equal(db.notebook().about, '旧基础资料');
  assert.equal(db.notebook().notes.find((n) => n.id === 'b')?.section, 'memory');
  await send(db, '你好');
  assert.match(prompt, /关于用户\\n\\n旧基础资料/);
  assert.doesNotMatch(prompt, /旧私有内容/);
  db.change(db.notebook().revision, { type: 'about', about: '旧基础资料\n\n补充新的个人背景' });
  const again = open();
  assert.equal(again.notebook().about, '旧基础资料\n\n补充新的个人背景');
  assert.equal(again.notebook().notes.find((n) => n.id === 'b')?.source?.message, 'foo');
  await send(again, '你好', 'B');
  assert.match(prompt, /补充新的个人背景/);
  assert.doesNotMatch(prompt, /旧私有内容/);
});

test('v0.0.8 真实 SQLite 升级到简介模式（v4）：旧基础合并为单一简介、超长不截断、单份背景优先保留称呼、重启一致', async (t) => {
  const { core, path, open } = fixture(t);
  const old = new DatabaseSync(path);
  const store = sqliteMemory(old, 'personal');
  const scope = 'local-user';
  const longA = '历史旧背景一'.repeat(180); // 1080 字 ≈ 3240 字节
  const longB = '历史旧背景二'.repeat(180); // 1080 字 ≈ 3240 字节
  const longC = '历史旧背景三'.repeat(180); // 1080 字 ≈ 3240 字节
  store.change([
    { put: { scope, id: 'settings', kind: 'preferences', text: '', source: 'local',
      metadata: { enabled: true, learn: true, history: false, instructions: '优先给要点', revision: 'old-rev' } }, at: 10 },
    { put: { scope, id: 'nick-base', kind: 'note', text: '叫我小竹', source: 'learned',
      metadata: { kind: 'saved', origin: 'learned', category: 'nickname', usage: 'base',
        source: { thread: 't1', message: 'm1', updated: 50 } } }, at: 50 },
    { put: { scope, id: 'nick-lookup', kind: 'note', text: '按需旧称呼小雨', source: 'manual',
      metadata: { kind: 'saved', origin: 'manual', category: 'nickname', usage: 'lookup' } }, at: 60 },
    { put: { scope, id: 'proj-lookup', kind: 'note', text: '项目代号云帆', source: 'explicit',
      metadata: { kind: 'saved', origin: 'explicit', category: 'project', usage: 'lookup' } }, at: 70 },
    { put: { scope, id: 'about-1', kind: 'note', text: longA, source: 'manual',
      metadata: { kind: 'about', origin: 'manual' } }, at: 80 },
    { put: { scope, id: 'about-2', kind: 'note', text: longB, source: 'manual',
      metadata: { kind: 'about', origin: 'manual' } }, at: 90 },
    { put: { scope, id: 'about-3', kind: 'note', text: longC, source: 'manual',
      metadata: { kind: 'about', origin: 'manual' } }, at: 100 },
    { put: { scope, id: 'ex-1', kind: 'exclude', text: '', source: 'forget' }, at: 110 },
  ]);
  old.close();

  let sentPrompt = '';
  core.register(generateText, ({ messages }) => {
    sentPrompt = JSON.stringify(messages);
    return { text: '你好小竹', model: 'fixture' };
  });

  const db1 = open();
  const state1 = db1.notebook();
  assert.equal(state1.schemaVersion, 4);
  assert.equal(state1.instructions, '优先给要点');
  assert.equal(state1.notes.filter((n) => n.section === 'about').length, 0);
  assert.equal(state1.notes.filter((n) => n.section === 'memory').length, 2);
  // 总字数远超原 2000 字上限，完整保留不截断
  assert.ok(state1.about.includes('叫我小竹'));
  assert.ok(state1.about.includes(longA));
  assert.ok(state1.about.includes(longB));
  assert.ok(state1.about.includes(longC));

  // 实际请求仅发单份「关于用户」简介，在 6800 容量压力下优先保留称呼，绝不发旧版 JSON 元数据或按需记录
  const reply = await send(db1, '我是谁？');
  assert.equal(reply.thread.messages.at(-1)?.status, 'complete');
  assert.match(sentPrompt, /关于用户\\n\\n叫我小竹/);
  assert.match(sentPrompt, /优先给要点/);
  assert.doesNotMatch(sentPrompt, /"来源"|"维护方式"/);
  assert.doesNotMatch(sentPrompt, /按需旧称呼小雨/);
  assert.doesNotMatch(sentPrompt, /项目代号云帆/);
  assert.ok(reply.thread.messages.at(-1)?.usedNotes?.includes('about:profile'));

  // 重启多次保持完全一致
  const db2 = open();
  assert.deepEqual(db2.notebook(), state1);
  const db3 = open();
  assert.deepEqual(db3.notebook(), state1);
});

test('分组、置顶、归档、手动标题跨重启保留，导出只选定的对话', async (t) => {
  const { core, open } = fixture(t);
  core.register(generateText, () => ({ model: 'offline', text: '文档简报' }));
  const first = open();
  await send(first, '其他秘密', 'other');
  const a = await first.ask('one', { type: 'send', question: '# 简报\n材料', materials: [
    { title: '资料.md', text: '待核验的原文' }] }, noop, noop);
  assert.equal(a.thread.title, '简报');
  assert.match(first.markdown('one'), /资料.md[\s\S]+待核验的原文/);
  first.rename('one', '手写标题', { archived: true, group: '设计', pinned: true });
  const id = a.thread.messages[0]!.id;
  await first.ask('one', { type: 'edit', target: id, question: '新问题' }, noop, noop);
  const restored = open();
  const state = restored.list().find((thread) => thread.id === 'one')!;
  assert.equal(state.title, '手写标题');
  assert.equal(state.archived, true);
  assert.equal(state.pinned, true);
  assert.equal(state.group, '设计');
  const md = restored.markdown('one');
  assert.match(md, /手写标题[\s\S]+新问题[\s\S]+文档简报/);
  assert.doesNotMatch(md, /其他秘密|reasoning_content/);
  restored.remove('one');
  assert.throws(() => restored.markdown('one'));
});

test('旧会话含历史固定决定与回滚元数据仍可正常读取，且不再作为固定决定带入模型请求', async (t) => {
  const { core, path, open } = fixture(t);
  let last = '';
  core.register(generateText, ({ messages }) => {
    last = messages.at(-1)!.content;
    return { model: 'demo', text: '已按常规上下文回答。' };
  });
  const seed = new DatabaseSync(path);
  const store = sqliteMemory(seed, 'chat');
  store.change([
    { put: { scope: 'legacy-dec', id: 'title', kind: 'thread', source: 'desktop', text: '旧决定会话', metadata: {} }, at: 10 },
    { put: { scope: 'legacy-dec', id: 'q1', kind: 'message', source: 'desktop', text: '讨论行程',
      metadata: { parent: null, role: 'user', created: 10, status: 'complete', decision: '旧版固定决定走山路' } }, at: 10 },
    { put: { scope: 'legacy-dec', id: 'a1', kind: 'message', source: 'desktop', text: '选项一走山路。选项二坐船。',
      metadata: { parent: 'q1', role: 'assistant', created: 11, status: 'complete',
        rolledBackRevisions: [{ id: 'old-rb', created: 12, text: '旧回滚追加', submitted: true }] } }, at: 11 },
  ]);
  seed.close();
  const db = open();
  const loaded = db.list().find((x) => x.id === 'legacy-dec')!;
  assert.equal(loaded.messages.length, 2);
  assert.equal(loaded.messages[0]!.content, '讨论行程');
  await send(db, '继续', 'legacy-dec');
  assert.doesNotMatch(last, /用户固定的本会话决定|旧回滚追加/);
});
