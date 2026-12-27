import { rankRecords, recallMemory, searchMemory } from './recall.js';
export * from './recall.js';
import type { DatabaseSync } from 'node:sqlite';
import { defineCapability, type Hacore } from '@haharness/hacore';

export interface Key {
  scope: string;
  id: string;
}
export interface Entry extends Key {
  kind: string;
  source: string;
  text: string;
  metadata?: Record<string, unknown>;
}
export interface Stored extends Entry {
  created: number;
  updated: number;
}
export interface Query {
  scope?: string;
  id?: string;
  kind?: string;
  source?: string;
  keyword?: string;
  since?: number;
  until?: number;
}
export type Change = { put: Entry; at?: number } | { remove: Key };
export const queryMemory = defineCapability<Query, Stored[]>('memory.query');
export const changeMemory = defineCapability<readonly Change[], void>('memory.change');

export interface Memory {
  query(filter: Query): Stored[];
  change(changes: readonly Change[]): void;
}

function name(value: string) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new TypeError('无效的记录标识');
  return value;
}

function time(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('无效的时间');
  return value;
}

// 由宿主绑定隔离空间和数据库生命周期。一次 change 可嵌入宿主的迁移事务。
export function sqliteMemory(db: DatabaseSync, space: string): Memory {
  name(space);
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_v1 (
      space TEXT NOT NULL, scope TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL,
      source TEXT NOT NULL, text TEXT NOT NULL, metadata TEXT NOT NULL,
      created INTEGER NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(space,scope,id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS memory_kind ON memory_v1(space,kind,updated);
  `);
  const put = db.prepare(`INSERT INTO memory_v1 VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(space,scope,id) DO UPDATE SET kind=excluded.kind, source=excluded.source,
      text=excluded.text, metadata=excluded.metadata, updated=excluded.updated`);
  const remove = db.prepare('DELETE FROM memory_v1 WHERE space=? AND scope=? AND id=?');
  return {
    change(changes) {
      db.exec('SAVEPOINT memory_batch');
      try {
        for (const item of changes) {
          if ('remove' in item) {
            remove.run(space, name(item.remove.scope), name(item.remove.id));
            continue;
          }
          const e = item.put;
          const at = time(item.at ?? Date.now());
          if (typeof e.text !== 'string') throw new TypeError('无效的记录文本');
          put.run(space, name(e.scope), name(e.id), name(e.kind), name(e.source),
            e.text, JSON.stringify(e.metadata ?? {}), at, at);
        }
        db.exec('RELEASE memory_batch');
      } catch (error) {
        db.exec('ROLLBACK TO memory_batch; RELEASE memory_batch');
        throw error;
      }
    },
    query(filter) {
      const clauses = ['space=?'];
      if (Object.keys(filter).some((key) =>
        !['scope', 'id', 'kind', 'source', 'keyword', 'since', 'until'].includes(key))) {
        throw new TypeError('未知的查询条件');
      }
      const params: (string | number)[] = [space];
      for (const key of ['scope', 'id', 'kind', 'source'] as const) {
        const value = filter[key];
        if (value !== undefined) {
          clauses.push(key + '=?');
          params.push(name(value));
        }
      }
      if (filter.keyword !== undefined) {
        if (typeof filter.keyword !== 'string') throw new TypeError('无效的关键词');
        clauses.push('instr(lower(text),lower(?))>0');
        params.push(filter.keyword);
      }
      if (filter.since !== undefined) {
        clauses.push('updated>=?');
        params.push(time(filter.since));
      }
      if (filter.until !== undefined) {
        clauses.push('updated<=?');
        params.push(time(filter.until));
      }
      return db.prepare('SELECT * FROM memory_v1 WHERE ' + clauses.join(' AND ') + ' ORDER BY rowid')
        .all(...params).map((r) => ({
          scope: String(r.scope), id: String(r.id), kind: String(r.kind), source: String(r.source),
          text: String(r.text), metadata: JSON.parse(String(r.metadata)),
          created: Number(r.created), updated: Number(r.updated),
        }));
    },
  };
}

export function registerMemory(core: Hacore, memory: Memory) {
  core.register(searchMemory, (input) => rankRecords(memory.query(input.filter ?? {}), input, 'search'));
  core.register(recallMemory, (input) => rankRecords(memory.query(input.filter ?? {}), input));
  core.register(queryMemory, (query) => memory.query(query));
  core.register(changeMemory, (changes) => memory.change(changes));
}
export * from './personal.js';
export * from './notebook.js';
export * from './memory-tools.js';
export * from './instructions.js';
export * from './recall-tools.js';
