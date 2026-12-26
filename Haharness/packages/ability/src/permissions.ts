import type { Ability, Discovery } from './discovery.js';

export interface ToolBundle extends Ability {
  readonly tools: readonly string[];
}

/** 固定本任务获知的范围。来源撤下或变更权限后，该选择不能再执行。 */
export function taskGrants(entries: readonly Ability[], selected: readonly string[], directory?: Discovery) {
  const known = new Map<string, Ability & { tools: string[] }>();
  for (const item of entries) {
    if (known.has(item.id)) throw new Error('无效能力选择');
    known.set(item.id, { ...item, tools: [...(item.tools ?? [])] });
  }
  const granted = new Set<string>();
  const denied = new Set<string>();
  function matches(item: Ability & { tools: string[] }) {
    if (item.available === false) return;
    if (!directory) return item;
    const live = directory.resolve(item.id);
    if (!live || live.title !== item.title || live.description !== item.description ||
        !!live.network !== !!item.network || !!live.mentionable !== !!item.mentionable ||
        !!live.requestable !== !!item.requestable || item.tools.length !== (live.tools?.length ?? 0) ||
        !item.tools.every(tool => live.tools?.includes(tool))) return;
    return item;
  }
  function current(id: string) {
    const item = known.get(id);
    return item && matches(item);
  }
  for (const id of selected) {
    if (!current(id)?.mentionable) throw new Error('无效能力选择');
    granted.add(id);
  }
  const canAsk = (id: string) => !granted.has(id) && !denied.has(id) && !!current(id)?.requestable;
  return {
    canAsk,
    has: (id: string) => granted.has(id) && !!current(id),
    permits: (tool: string) => [...granted].some(id => current(id)?.tools.includes(tool)),
    /** 运行中由用户明确选中的提及按当前声明生效；不得覆写已变更的既有授权，且保留模型拒绝记录。 */
    grant(item: Ability) {
      const record = { ...item, tools: [...(item.tools ?? [])] };
      if (!record.mentionable || !matches(record)) throw new Error('无效能力选择');
      const existing = known.get(record.id);
      if (existing && granted.has(record.id) && !matches(existing)) throw new Error('该能力权限已变化，请重新发起任务');
      known.set(record.id, record);
      granted.add(record.id);
    },
    decide(id: string, yes: boolean) {
      if (!canAsk(id)) throw new Error('本次授权已失效');
      (yes ? granted : denied).add(id);
    },
  };
}
