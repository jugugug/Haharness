import { DatabaseSync } from 'node:sqlite';
import type { RunContext } from '@haharness/hacore';
import { ModelError, type TextMessage } from '@haharness/model';
import { createChat } from '../chat.js';
import type { Thread, Turn } from './protocol.js';

/** 每次只写入一个已结束的轮次。换会话不影响已经发出的请求。 */
export class Conversations {
  private readonly db: DatabaseSync;
  private readonly active = new Map<string, AbortController>();
  private closed = false;

  constructor(path: string, private readonly runtime: () => RunContext) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, updated INTEGER NOT NULL, turns TEXT NOT NULL
      ) STRICT
    `);
  }

  list(): Thread[] {
    return this.db.prepare('SELECT * FROM threads ORDER BY updated DESC').all().map((row) => ({
      id: String(row.id), title: String(row.title), updated: Number(row.updated),
      turns: JSON.parse(String(row.turns)) as Turn[],
    }));
  }

  private ensureIdle(id: string) {
    if (this.active.has(id)) throw new Error('本对话正在生成回复。');
  }

  rename(id: string, title: string) {
    this.ensureIdle(id);
    this.db.prepare('UPDATE threads SET title = ? WHERE id = ?').run(title, id);
  }

  remove(id: string) {
    this.ensureIdle(id);
    this.db.prepare('DELETE FROM threads WHERE id = ?').run(id);
  }

  stop(id: string) {
    this.active.get(id)?.abort();
  }

  async ask(id: string, question: string, emit: (text: string) => void): Promise<Turn> {
    this.ensureIdle(id);
    const row = this.db.prepare('SELECT turns FROM threads WHERE id = ?').get(id);
    const turns: Turn[] = row ? JSON.parse(String(row.turns)) : [];
    const history = turns.flatMap<TextMessage>((turn) => turn.status === 'complete' ? [
      { role: 'user', content: turn.question },
      { role: 'assistant', content: turn.answer },
    ] : []);
    const request = new AbortController();
    this.active.set(id, request);
    const turn: Turn = { question, answer: '', status: 'generating' };
    try {
      const ask = createChat(this.runtime(), history);
      const reply = await ask(question, {
        signal: request.signal,
        onDelta: (text) => {
          if (request.signal.aborted) return;
          turn.answer += text;
          emit(text);
        },
      });
      turn.answer = reply.text;
      turn.status = 'complete';
    } catch (error) {
      turn.status = 'error';
      turn.error = error instanceof ModelError ? error.message : '生成失败，请检查模型配置。';
    } finally {
      this.active.delete(id);
    }
    if (request.signal.aborted) {
      turn.status = 'stopped';
      delete turn.error;
    }
    if (!this.closed) {
      this.db.prepare(`
        INSERT INTO threads VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET turns = excluded.turns, updated = excluded.updated
      `).run(id, question.replace(/\s+/g, ' ').slice(0, 60), Date.now(), JSON.stringify([...turns, turn]));
    }
    return turn;
  }

  close() {
    this.closed = true;
    for (const request of this.active.values()) request.abort();
    this.db.close();
  }
}
