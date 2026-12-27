import { createFinder, type Candidate, type Guide, type LocalOperation } from './agent.js';
import { toolset, type Tool, type ToolInfo, type Toolset } from './tools.js';
import type { Ability, Discovery } from './discovery.js';

type Schema = Pick<Tool, 'id' | 'description' | 'parameters'>;
type Listed<T> = readonly { id: string; value: T }[];
export interface AgentDirectory {
  discovery: 'off' | 'direct' | 'search';
  guides: Listed<Guide>;
  local: Listed<LocalOperation>;
  abilities: Discovery;
}

// 宿主只把显式安装的公开说明、本地只读扩展和当前可用的既有操作交给 Agent。
export function agentAccess(modules: AgentDirectory, base: Toolset,
  allowed: () => (tool: ToolInfo) => boolean, askable: () => readonly Ability[], reserved: (id: string) => boolean = () => false) {
  const search = modules.discovery === 'search';
  const guides = search ? modules.guides : [];
  const local = new Map<string, { tool: Tool; active: () => boolean; terms: readonly string[] }>();
  const extensions = modules.discovery === 'off' ? [] : [...modules.local].sort((a, b) => a.id.localeCompare(b.id, 'en'));
  for (const { id, value } of extensions) {
    const tool = value.create();
    if (tool.id !== id || tool.effects.network || tool.effects.writes || reserved(id))
      throw new Error('本地扩展必须使用独立名称并且只读、离线');
    local.set(id, { tool, terms: value.terms ?? tool.terms ?? [],
      active: () => tool.available !== false && (value.available?.() ?? true) });
  }
  const enabled = () => search && (guides.some(g => g.value.available?.() ?? true) ||
    [...local.values()].some(t => t.active()));
  const candidates = (): Candidate[] => {
    const visible = allowed();
    const rows: Candidate[] = [];
    for (const t of base) if (t.id !== 'tools.request' && visible(t)) {
      rows.push({ id: t.id, title: t.title, description: t.description, mode: 'ready', network: t.effects.network,
        terms: t.terms ?? [] });
    }
    for (const [id, { tool, active, terms }] of local) if (active()) {
      rows.push({ id, title: tool.title, description: tool.description, terms, mode: 'ready' });
    }
    for (const { id, value } of guides) if (value.available?.() ?? true) {
      rows.push({ id, title: value.title, description: value.description, mode: 'info', terms: value.terms ?? [] });
    }
    for (const item of askable()) {
      const terms = base.filter(tool => item.tools?.includes(tool.id) && tool.effects.network && !visible(tool))
        .flatMap(tool => [tool.title, ...(tool.terms ?? [])]);
      rows.push({ id: item.id, title: item.title, description: item.description, mode: 'ask', network: !!item.network, terms });
    }
    return rows;
  };
  const finder = createFinder(candidates, new Set(local.keys()));
  const find = finder.tool.id;
  const tools = toolset(base, [...local.values()].map(t => t.tool), search ? [finder.tool] : []);
  const ids = new Set(tools.map(t => t.id));
  for (const id of [...guides.map(g => g.id), ...modules.abilities.discover({ requestable: true,
    limit: Number.MAX_SAFE_INTEGER }).map(a => a.id)]) {
    if (ids.has(id)) throw new Error('Agent 候选标识重复');
    ids.add(id);
  }
  const receipts = new Set<string>();
  const expired = new Set<string>();
  function visible(tool: ToolInfo, preview = false) {
    if (tool.id === find) return enabled();
    const entry = local.get(tool.id);
    if (entry) return entry.active() && (!search || (!preview && finder.loaded(tool.id)));
    return undefined;
  }

  // 先保留已有能力，再为本次命中的参数定义留出空间。没有后续操作机会时收起查找。
  function select(input: readonly Schema[], remaining: number, calls: number,
    room: (schemas: readonly Schema[], reserveBytes: number) => boolean | number) {
    const chosen = input.filter(t => t.id !== find && (!search || !local.has(t.id)));
    const optional = input.filter(t => t.id !== find && search && local.has(t.id));
    const lookup = input.find(t => t.id === find);
    if (lookup && remaining >= 2 && calls >= 2) optional.push(lookup);
    // 新宿主直接试算候选内容，兼容旧宿主报告剩余字节数。
    const reserveBytes = 1024;
    for (const item of optional) {
      const capacity = room([...chosen, item], reserveBytes);
      if (typeof capacity === 'number' ? capacity >= reserveBytes : capacity) chosen.push(item);
    }
    return chosen;
  }

  function project(name: string, call: string, content: string, active: ReadonlySet<string> | undefined, preview: boolean) {
    const entry = local.get(name);
    if (entry && !entry.active() && JSON.parse(content).status !== 'denied')
      return JSON.stringify({ status: 'omitted', reason: '该操作已不可用' });
    if (name !== find) return content;
    if (preview || expired.has(call)) return JSON.stringify({ status: 'omitted', reason: '要求已变化，查找结果已过期' });
    const result = JSON.parse(content);
    if (result.status !== 'success') return content;
    const current = candidates();
    const hits = result.data.hits.filter((hit: Candidate) =>
      current.some(row => row.id === hit.id && row.mode === hit.mode) &&
      (hit.mode === 'info' || !active || active.has(hit.mode === 'ask' ? 'tools.request' : hit.id)));
    return JSON.stringify({ status: 'success', data: { hits } });
  }
  return {
    tools, visible, select, project,
    record(id: string, callId: string) { if (id === find) receipts.add(callId); },
    revise() {
      finder.clear();
      for (const id of receipts) expired.add(id);
      receipts.clear();
    },
  };
}
