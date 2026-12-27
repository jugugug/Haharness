import { defineCapability, definePoint, type Directory, type Install } from '@haharness/hacore';

export interface Section {
  readonly id: string;
  readonly parts: readonly string[];
  readonly extra?: number;
  readonly required?: boolean;
  readonly priority?: number;
  readonly group?: string;
  readonly dedupeKey?: string;
}

export interface ContextInput {
  readonly factor?: number;
  readonly capacity: number;
  readonly reserve: number;
  readonly limits?: Readonly<Record<string, number>>;
  readonly sections: readonly Section[];
}

export interface ContextReport {
  included: string[];
  omitted: string[];
  used: number;
  available: number;
  estimated: boolean;
  groups?: Record<string, number>;
}

export class ContextOverflow extends Error {}
export const buildContext = defineCapability<ContextInput, ContextReport>('context.build');

export interface Counter {
  estimated: boolean;
  count: (section: Section) => number;
}

// 按 UTF-8 字节数加分段开销保守估算。宿主可提供目标模型的计数器。
const encoder = new TextEncoder();
const fallback = Object.freeze<Counter>({
  estimated: true,
  count: ({ parts }) => parts.reduce((n, part) => n + encoder.encode(part).length + 8, 0),
});

// 同一次装配共享计数器。同步预检不能通过异步 run 发起实际请求。
const counters = definePoint<Counter>('context.counter');
export function installContext({ register, offer }: Pick<Install, 'register'> & Partial<Pick<Install, 'offer'>>,
  counter: Counter) {
  const fixed = Object.freeze({ estimated: counter.estimated, count: counter.count.bind(counter) });
  register(buildContext, createBuilder(fixed));
  offer?.(counters, buildContext.id, fixed);
}

export function contextCounter(directory: Directory): Counter {
  return directory.all(counters)[0]?.value ?? fallback;
}

export function sectionCost(section: Section, factor = 1, counter: Counter = fallback) {
  if (!Number.isFinite(factor) || factor <= 0) throw new RangeError('无效的校准系数');
  const extra = section.extra ?? 0;
  if (!Number.isSafeInteger(extra) || extra < 0) throw new RangeError('无效的额外用量');
  const base = counter.count(section);
  if (!Number.isSafeInteger(base) || base < 0) throw new RangeError('无效的分组用量');
  const cost = Math.ceil(base * factor) + extra;
  if (!Number.isSafeInteger(cost) || cost < 0) throw new RangeError('无效的分组用量');
  return cost;
}

export function createBuilder(counter: Counter = fallback) {
  return ({ capacity, reserve, sections, limits = {}, factor = 1 }: ContextInput): ContextReport => {
    if (!Number.isSafeInteger(capacity) || !Number.isSafeInteger(reserve) ||
        capacity <= 0 || reserve < 0 || reserve >= capacity) throw new RangeError('无效的上下文预算');
    if (!Number.isFinite(factor) || factor <= 0) throw new RangeError('无效的校准系数');
    const available = capacity - reserve;
    const caps = new Map(Object.entries(limits));
    for (const cap of caps.values()) {
      if (!Number.isSafeInteger(cap) || cap < 0) throw new RangeError('无效的分组预算');
    }
    const totals = new Map<string, number>();
    const keys = new Set<string>();
    const selected = new Set<string>();
    const seen = new Set<string>();
    let used = 0;
    const ranked = sections.map((section, index) => {
      const { id, parts, priority = 0 } = section;
      if (!id.trim() || seen.has(id) || !Number.isFinite(priority) || !parts.length ||
          parts.some((s) => typeof s !== 'string')) throw new TypeError('无效或重复的上下文分组');
      seen.add(id);
      const cost = sectionCost(section, factor, counter);
      return { id, index, priority, cost, group: section.group, key: section.dedupeKey, required: Boolean(section.required) };
    });
    ranked.sort((a, b) => Number(b.required) - Number(a.required) ||
      b.priority - a.priority || b.index - a.index);
    for (const group of ranked) {
      if (!group.required && group.key && keys.has(group.key)) continue;
      const name = group.group;
      const total = (name ? totals.get(name) ?? 0 : 0) + group.cost;
      if (group.cost > available - used || (name && total > (caps.get(name) ?? Infinity))) {
        if (group.required) throw new ContextOverflow('必要内容超出上下文预算，请缩短输入。');
        continue;
      }
      used += group.cost;
      if (name) totals.set(name, total);
      if (group.key) keys.add(group.key);
      selected.add(group.id);
    }
    const included: string[] = [], omitted: string[] = [];
    for (const { id } of sections) (selected.has(id) ? included : omitted).push(id);
    return { included, omitted, used, available, estimated: counter.estimated,
      ...(totals.size && { groups: Object.fromEntries(totals) }) };
  };
}
export * from './projection.js';
