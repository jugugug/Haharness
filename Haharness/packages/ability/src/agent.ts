import { definePoint } from '@haharness/hacore';
import { defineTool, type Tool } from './tools.js';

interface Searchable {
  readonly terms?: readonly string[];
  readonly available?: () => boolean;
}

/** 仅供公开查阅的静态说明，不带执行接口。 */
export interface Guide extends Searchable {
  readonly title: string;
  readonly description: string;
}

/** 宿主显式选择的本地只读操作。每个任务独立绑定，不在搜索时创建。 */
export interface LocalOperation extends Searchable {
  readonly create: () => Tool;
}

function capture<T extends Searchable>(value: T): T {
  return Object.freeze({ ...value, ...(value.terms && { terms: Object.freeze([...value.terms]) }) });
}
export const guidePoint = definePoint<Guide>('agent.guide', capture);
export const localOperationPoint = definePoint<LocalOperation>('agent.local', capture);

export interface Candidate {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly terms?: readonly string[];
  readonly mode: 'ready' | 'info' | 'ask';
  readonly network?: boolean;
}

// 只索引已授权公开的文字。中文按相邻双字匹配，英文和数字按词匹配。
const generic = new Set(['查询', '查找', '搜索', '获取', '确认', '核实', '本地', '信息', '相关', '记录', '返回',
  '数据', '按名', '名称', '编号', '代号', '服务', '工具', '能力', '功能', '可用', '操作', '查阅', '使用',
  'find', 'search', 'get', 'the', 'for', 'and', 'tool', 'local']);
function words(text: string) {
  const tokens = new Set<string>();
  for (const [word] of text.normalize('NFKC').toLowerCase().matchAll(/[\p{Script=Han}]+|[a-z0-9]+/gu)) {
    if (/^[a-z0-9]/.test(word)) tokens.add(word);
    else {
      const chars = Array.from(word);
      for (let i = 1; i < chars.length; i++) tokens.add(chars[i - 1]! + chars[i]!);
    }
  }
  return tokens;
}

export function matchCandidates(visible: readonly Candidate[], query: string) {
  const input = words(query);
  for (const token of generic) input.delete(token);
  const rows = visible.map(item => {
    const title = words(item.title);
    const terms = words(item.terms?.join(' ') ?? '');
    const description = words(item.description);
    let score = 0;
    for (const part of input) score += title.has(part) ? 3 : terms.has(part) ? 2 : description.has(part) ? 1 : 0;
    return { item, score };
  });
  return rows.filter(row => row.score > 0)
    .sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id, 'en'))
    .slice(0, 3)
    .map(({ item: { id, title, description, mode, network } }) => ({
      id, mode, title: title.slice(0, 80), description: description.slice(0, 280), ...(network && { network }),
    }));
}

/** 仅记录本任务见过的候选。每次检索、提供参数与实际执行都由宿主重新判断权限。 */
export function createFinder(visible: () => readonly Candidate[], deferred: ReadonlySet<string>) {
  const loaded = new Set<string>();
  const tool = defineTool({
    id: 'agent.find', title: '查找可用能力',
    description: '查找尚未列出的本地业务工具和产品说明。要查特定业务记录、调用本地服务或查操作指南，现有工具不匹配时先查这里。用业务主题词，不要只写“查询”。ready 以接下来提供的工具为准，info 直接阅读，ask 只能向 tools.request 申请对应 id。查找不会执行或授权。没有匹配时禁止试用无关工具。',
    fields: { query: { type: 'string', maxLength: 128, description: '简短用途关键词，无需知道名称。不要填写私人资料。' } },
    effects: { network: false, writes: false },
    execute({ query }) {
      const hits = matchCandidates(visible(), query);
      for (const hit of hits) if (hit.mode === 'ready' && deferred.has(hit.id)) {
        loaded.delete(hit.id);
        loaded.add(hit.id);
        if (loaded.size > 6) loaded.delete(loaded.values().next().value!);
      }
      return { summary: '找到 ' + hits.length + ' 项', data: { hits } };
    },
  });
  return {
    tool,
    loaded: (id: string) => loaded.has(id),
    clear: () => loaded.clear(),
  };
}
