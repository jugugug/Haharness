import type { Ability, Discovery } from './discovery.js';

export interface ToolBundle extends Ability {
  readonly tools: readonly string[];
}

/** 固定本任务获知的范围。来源撤下或变更权限后，该选择不能再执行。 */
export function taskGrants(entries: readonly Ability[], selected: readonly string[], directory?: Discovery) {
  const known = new Map(entries.map(item => [item.id, { ...item, tools: [...(item.tools ?? [])] }]));
  const granted = new Set(selected);
  const denied = new Set<string>();
  function current(id: string) {
    const item = known.get(id);
    if (!item || item.available === false) return;
    if (!directory) return item;
    const live = directory.resolve(id);
    if (!live || live.title !== item.title || live.description !== item.description ||
        !!live.network !== !!item.network || !!live.mentionable !== !!item.mentionable ||
        !!live.requestable !== !!item.requestable || item.tools.length !== (live.tools?.length ?? 0) ||
        !item.tools.every(tool => live.tools?.includes(tool))) return;
    return item;
  }
  if (known.size !== entries.length || selected.some(id => !current(id)?.mentionable))
    throw new Error('无效能力选择');
  const canAsk = (id: string) => !granted.has(id) && !denied.has(id) && !!current(id)?.requestable;
  return {
    canAsk,
    has: (id: string) => granted.has(id) && !!current(id),
    permits: (tool: string) => [...granted].some(id => current(id)?.tools.includes(tool)),
    decide(id: string, yes: boolean) {
      if (!canAsk(id)) throw new Error('本次授权已失效');
      (yes ? granted : denied).add(id);
    },
  };
}
