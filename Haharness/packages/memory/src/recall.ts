import { defineCapability } from '@haharness/hacore';
import type { Query, Stored } from './index.js';

export interface SearchInput {
  text: string;
  filter?: Query;
  excludeScopes?: readonly string[];
  limit?: number;
}
export interface Candidate {
  id: string;
  scope: string;
  text: string;
  updated: number;
  title?: string;
}
export interface Hit<T> {
  record: T;
  score: number;
  matched: string[];
}

export const searchMemory = defineCapability<SearchInput, Hit<Stored>[]>('memory.search');
export const recallMemory = defineCapability<SearchInput, Hit<Stored>[]>('memory.recall');

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim();
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

/** 允许产品先组合记录或过滤权限，再对任意来源的候选材料做本地排序。 */
export function rankRecords<T extends Candidate>(records: readonly T[], input: Omit<SearchInput, 'filter'>,
  mode: 'search' | 'recall' = 'recall'): Hit<T>[] {
  const { limit = 10, excludeScopes = [] } = input;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('无效的检索数量');
  const phrase = normalize(input.text).slice(0, 512);
  const terms = new Set<string>();
  for (const word of segmenter.segment(phrase)) {
    if (!word.isWordLike) continue;
    if (word.segment.length > 1 || phrase.length === 1) terms.add(word.segment);
    if (terms.size >= 40) break;
  }
  // 部分 ICU 版本会把“构建”等词拆成两个单字，从原始连续汉字补齐相邻字对。
  for (const [run] of phrase.matchAll(/\p{Script=Han}{2,}/gu)) {
    if (mode === 'search') terms.add(run);
    else {
      const chars = [...run];
      for (let i = 1; i < chars.length && terms.size < 48; i++) terms.add(chars.slice(i - 1, i + 1).join(''));
    }
    if (terms.size >= 48) break;
  }
  if (phrase && !terms.size) terms.add(phrase);
  const excluded = new Set(excludeScopes);
  const hits: Hit<T>[] = [];
  const frequencies = new Map<string, number>();
  for (const record of records) {
    if (excluded.has(record.scope)) continue;
    const title = normalize(record.title ?? '');
    const body = normalize(record.text);
    const matched = [...terms].filter((word) => title.includes(word) || body.includes(word));
    if (phrase && !matched.length) continue;
    for (const word of matched) frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
    hits.push({ record, matched, score: phrase && (body.includes(phrase) || title.includes(phrase)) ? 6 : 0 });
  }
  for (const hit of hits) {
    const title = normalize(hit.record.title ?? '');
    for (const word of hit.matched) {
      const weight = 1 + Math.log((hits.length + 1) / (1 + frequencies.get(word)!));
      hit.score += weight * (title.includes(word) ? 2 : 1);
    }
  }
  hits.sort((a, b) => b.score - a.score || b.record.updated - a.record.updated);
  const seen = new Set<string>();
  const result: Hit<T>[] = [];
  for (const hit of hits) {
    const key = normalize(hit.record.text).replace(/\s+/g, ' ');
    if (mode === 'recall' && seen.has(key)) continue;
    seen.add(key);
    result.push(hit);
    if (result.length === limit) break;
  }
  return result;
}
