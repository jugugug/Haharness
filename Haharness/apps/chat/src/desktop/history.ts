import { DatabaseSync } from 'node:sqlite';
import { Notebook, normalizeNote, sqliteMemory, type Change, type Memory, type Stored } from '@haharness/memory';
import { historyQuestion, mergeRolledBackRevisions, type Message, type Thread } from './protocol.js';

export function message(role: Message['role'], content: string, parent: string | null, at = Date.now()): Message {
  return { id: crypto.randomUUID(), parent, role, content, created: at, updated: at,
    status: role === 'user' ? 'complete' : 'generating' };
}

function header(thread: Thread): Change {
  return { put: { scope: thread.id, id: 'title', kind: 'thread', source: 'desktop', text: thread.title,
    metadata: { pinned: thread.pinned, archived: thread.archived, group: thread.group, manualTitle: thread.manualTitle } },
    at: thread.updated };
}

function record(scope: string, item: Message, rollback?: Message): Change {
  const { id, content, updated, created, ...metadata } = item;
  if (metadata.run) {
    metadata.run = { ...metadata.run };
    delete metadata.run.trace;
  }
  return { put: { scope, id, text: content, kind: 'message', source: 'desktop',
    metadata: { ...metadata, created, rollback } }, at: updated };
}

function decode(row: Stored): Message {
  const { rollback: _, ...fields } = row.metadata!;
  return { ...fields, id: row.id, content: row.text, updated: row.updated } as Message;
}

export class History {
  private readonly db: DatabaseSync;
  private readonly store: Memory;
  readonly notebook: Notebook;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    try {
      this.store = sqliteMemory(this.db, 'chat');
      this.notebook = new Notebook(sqliteMemory(this.db, 'personal'), removed => {
        // 只有 Chat 解释消息元数据和可能复述记忆的原文（同时覆盖精简正文与原话依据）。
        const ids = new Set(removed.map(n => n.id));
        const texts = removed.flatMap(n => [n.text, n.evidence ?? '']).map(normalizeNote).filter(s => s.length >= 3);
        const messages = this.store.query({ kind: 'message' }).map(decode);
        const questions = new Map(messages.filter(m => m.role === 'user').map(m => [m.id, m.content]));
        const related = new Set<string>();
        function matches(value: string) {
          const text = normalizeNote(value);
          return texts.some(s => text.includes(s));
        }
        for (const item of messages) {
          if (item.usedNotes?.some(id => ids.has(id)) || matches(item.content)) related.add(item.id);
          if (item.role === 'assistant' && item.parent && (item.revisions?.length || item.additions?.length) &&
              matches(historyQuestion(questions.get(item.parent) ?? '', item))) related.add(item.parent);
        }
        return [...related];
      });
      this.db.exec('BEGIN IMMEDIATE');
      this.db.exec('CREATE TABLE IF NOT EXISTS run_trace (id TEXT PRIMARY KEY, scope TEXT, started INTEGER, payload TEXT)');
      this.prune();
      this.migrate();
      for (const row of this.store.query({ kind: 'message' })) {
        const item = decode(row);
        if (item.status !== 'generating') continue;
        const previous = row.metadata?.rollback as Message | undefined;
        item.status = 'interrupted';
        if (item.run) {
          delete item.run.approval;
          delete item.run.paused;
          item.run.phase = 'cancelled';
        }
        for (const action of item.actions ?? []) if (action.status === 'pending') {
          action.status = 'failed';
          action.summary = '未完成';
        }
        const restored = previous ? mergeRolledBackRevisions(previous, item) : item;
        this.store.change([record(row.scope, restored)]);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.close(); // 未提交的迁移随连接关闭回滚
      throw error;
    }
  }

  private migrate() {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='threads'").get()) return;
    for (const row of this.db.prepare('SELECT * FROM threads').all()) {
      const turns: unknown = JSON.parse(String(row.turns));
      if (!Array.isArray(turns)) throw new Error('无法读取旧会话');
      const thread: Thread = { id: String(row.id), title: String(row.title), updated: Number(row.updated), messages: [] };
      if (this.get(thread.id)) throw new Error('会话标识冲突');
      for (const t of turns) {
        if (typeof t.question !== 'string' || typeof t.answer !== 'string' ||
            !['complete', 'stopped', 'error', 'generating'].includes(t.status)) throw new Error('无法迁移旧消息');
        const user = message('user', t.question, thread.messages.at(-1)?.id ?? null, thread.updated);
        const answer = message('assistant', t.answer, user.id, thread.updated);
        answer.status = t.status;
        if (typeof t.error === 'string') answer.error = t.error;
        thread.messages.push(user, answer);
      }
      this.save(thread, thread.messages);
    }
    this.db.exec('DROP TABLE threads');
  }

  private read(row: Stored): Thread {
    return { ...row.metadata, id: row.scope, title: row.text, updated: row.updated,
      messages: this.store.query({ scope: row.scope, kind: 'message' }).map(decode) };
  }

  get(id: string) {
    const row = this.store.query({ scope: id, kind: 'thread' })[0];
    return row && this.read(row);
  }

  list() {
    return this.store.query({ kind: 'thread' }).sort((a, b) => b.updated - a.updated).map((row) => this.read(row));
  }

  save(thread: Thread, changed: Message[], discarded: Message[] = [], rollback?: Message) {
    const scope = thread.id;
    this.store.change([header(thread),
      ...discarded.map(({ id }) => ({ remove: { scope, id } })),
      ...changed.map((item) => record(scope, item, item.role === 'assistant' ? rollback : undefined))]);
  }

  // 诊断独立于会话内容。重试保留旧 runId，单条最多 32 KiB，最多 300 条。
  private prune() {
    this.db.prepare('DELETE FROM run_trace WHERE started < ? OR id IN (SELECT id FROM run_trace ORDER BY started DESC LIMIT -1 OFFSET 300)')
      .run(Date.now() - 14 * 86400000);
  }

  diagnostic(id: string) {
    const row = this.db.prepare('SELECT payload FROM run_trace WHERE id=? AND started>=?').get(id, Date.now()-14*86400000);
    return row && String(row.payload);
  }

  archive(scope: string, item: Message) {
    const p = item.run;
    if (!p) return;
    const trace = p.trace?.slice(-64) ?? [];
    let payload = '';
    do {
      payload = JSON.stringify({ id: p.id, step: p.step, elapsed: p.elapsed, phase: p.phase, failure: p.failure, rounds: p.rounds, research: p.research, excess: p.excess, trace });
      if (Buffer.byteLength(payload) <= 32768) break;
      trace.shift();
    } while (trace.length);
    if (Buffer.byteLength(payload) > 32768) return;
    this.db.prepare('INSERT OR REPLACE INTO run_trace VALUES (?,?,?,?)').run(p.id, scope, p.started, payload);
    this.prune();
  }

  remove(scope: string) {
    this.db.prepare('DELETE FROM run_trace WHERE scope=?').run(scope);
    this.store.change(this.store.query({ scope }).map(({ id }) => ({ remove: { scope, id } })));
  }

  close() { this.db.close(); }
}
