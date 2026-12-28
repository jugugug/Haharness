import { rankRecords } from './recall.js';
import { defineTool, ToolError, toolset } from '@haharness/ability';
import { categories, type NotebookState, type Section } from './personal.js';
import { pageFields } from './memory-tools.js';

export interface RecallEntry {
  kind: 'history' | 'note';
  id: string;
  scope: string;
  title: string;
  text: string;
  updated: number;
  localOnly?: boolean;
  section?: Section;
}

type Area = 'memory' | 'current' | 'history';
interface Entry extends RecallEntry {
  area: Area;
  searchText?: string;
}
interface Evidence { kind: string; id: string; updated?: number }
export interface RecallSources {
  snapshot(): NotebookState;
  current(): readonly RecallEntry[];
  history(): readonly RecallEntry[];
  overview(): { conversations: number; userMessages: number; newest?: string; oldest?: string };
  onLocalOnly(): void;
  issue(key: string): string;
  refs: ReadonlyMap<string, string>;
}

const effects = { writes: false, network: false, independent: true };

function sourceTypeOf(entry: Entry): string {
  if (entry.area === 'current') return '当前会话原文';
  if (entry.area === 'history') return '其他会话原文';
  return entry.section === 'about' ? '已保存事实·关于你' : '已保存事实·记忆';
}

// 所有来源按访问时的状态读取，窗口和排除规则由来源提供方负责。
export function recallTools(input: RecallSources) {
  const { snapshot, issue, refs, onLocalOnly } = input;
  function rows(scope: string) {
    const state = snapshot();
    const entries: Entry[] = [];
    if (!['all', 'current', 'history', 'memory'].includes(scope)) throw new ToolError('未知范围');
    if (scope === 'memory' && !state.enabled || scope === 'history' && !state.history)
      throw new ToolError('未授权该范围');
    if ((scope === 'memory' || scope === 'all') && state.enabled) {
      for (const n of state.notes) {
        entries.push({
          kind: 'note',
          scope: 'memory',
          area: 'memory',
          section: n.section,
          id: n.id,
          text: n.text,
          ...(n.evidence && n.evidence !== n.text && { searchText: n.text + '\n' + n.evidence }),
          title: categories[n.category],
          updated: n.updated,
        });
      }
    }
    if (scope === 'current' || scope === 'all')
      for (const item of input.current()) entries.push({ ...item, area: 'current' });
    if ((scope === 'history' || scope === 'all') && state.history)
      for (const item of input.history()) entries.push({ ...item, area: 'history' });
    return entries;
  }
  const key = (e: Entry) => (e.kind === 'note' ? 'note:' : 'turn:') + e.id;
  const source = ({ kind, id, scope, updated }: Entry) => ({ kind, id, scope, updated });
  const issued = new Map<string, { scope: Area; updated: number; text: string }>();
  // 检查点只保留引用。按当前授权和版本重建短摘录，不信任旧响应。
  function restore(evidence: readonly Evidence[]) {
    const current = new Map(rows('all').map((row) => [key(row), row]));
    const excerpts: { ref: string; sourceType: string; excerpt: string }[] = [];
    for (const item of evidence) {
      const row = current.get((item.kind === 'note' ? 'note:' : 'turn:') + item.id);
      if (!row || row.updated !== item.updated) throw new ToolError('原来源已变化，请重新检索');
      if (row.localOnly) onLocalOnly();
      const ref = issue(key(row));
      issued.set(ref, { scope: row.area, updated: row.updated, text: row.text });
      excerpts.push({ ref, sourceType: sourceTypeOf(row), excerpt: row.text.slice(0, 120) });
    }
    return excerpts.slice(-40);
  }
  const tools = toolset(
    defineTool({
      id: 'recall.search', title: '查找记忆与对话', effects,
      terms: ['以前', '上次', '过去的决定', '聊天记录', '之前讨论'],
      description: '仅查用户的个人记忆和聊天历史，无法查询独立业务记录。找以前聊过的内容、作品、项目代号、决定或记忆时优先用此工具。默认合并已授权来源并标明来源类型，省略关键词按时间列举，原文用 recall.read。',
      fields: {
        query: { type: 'string', maxLength: 160, optional: true },
        scope: { type: 'string', maxLength: 10, optional: true, description: 'all 默认，current 本会话，memory 个人记忆，history 其他会话' },
        ...pageFields,
      },
      execute({ query = '', scope = 'all', offset = 0, limit = 5 }) {
        const candidates = rows(scope).map((row) => ({ ...row, text: row.searchText ?? row.text, raw: row }));
        const hits = rankRecords(candidates, { text: query, limit: 1000 });
        const page = hits.slice(offset, offset + limit).map((hit) => hit.record.raw);
        if (page.some((e) => e.localOnly)) onLocalOnly();
        const items = page.map((e) => {
          const ref = issue(key(e));
          issued.set(ref, { scope: e.area, updated: e.updated, text: e.text });
          const index = Math.max(0, e.text.toLowerCase().indexOf(query.toLowerCase()) - 30);
          return {
            ref,
            scope: e.area,
            sourceType: sourceTypeOf(e),
            title: e.title.slice(0, 60),
            excerpt: e.text.slice(index, index + 110),
            length: e.text.length,
            date: new Date(e.updated).toISOString(),
          };
        });
        return {
          data: { items, nextOffset: offset + items.length < hits.length ? offset + items.length : null },
          summary: '找到 ' + items.length + ' 条候选' + (offset ? ' · 从第 ' + (offset + 1) + ' 条起' : ''),
          sources: page.map(source),
        };
      },
    }),
    defineTool({
      id: 'recall.read', title: '回看原文', effects, description: '按 recall.search 返回的 ref 分页阅读。nextOffset 非空表示仍有后文。',
      fields: {
        ref: { type: 'string', maxLength: 12 }, offset: pageFields.offset,
        limit: { type: 'integer', minimum: 1, maximum: 1800, optional: true },
      },
      execute({ ref, offset = 0, limit = 1600 }) {
        const saved = issued.get(ref);
        const row = saved && rows(saved.scope).find((e) => refs.get(key(e)) === ref && e.updated === saved.updated && e.text === saved.text);
        if (!row) throw new ToolError('来源已变化或不可用，请重新检索');
        if (row.localOnly) onLocalOnly();
        const end = offset + limit;
        const nextOffset = end < row.text.length ? end : null;
        return {
          data: { ref, scope: row.area, sourceType: sourceTypeOf(row), content: row.text.slice(offset, end), nextOffset },
          summary: (row.area === 'current' ? '本会话' : row.kind === 'note' ? '个人记忆' : '其他会话') +
            (nextOffset ? ' · 可继续翻页' : ' · 已读至结尾'),
          sources: [source(row)],
        };
      },
    }),
  );
  const overview = defineTool({
    id: 'recall.overview', title: '概览历史范围', effects, fields: {},
    description: '汇总可访问的其他会话数、用户消息数、日期范围和可见个人记忆数量，不代表完整聊天库。',
    execute() {
      const state = snapshot();
      if (!state.history) throw new ToolError('未授权该范围');
      const totals = input.overview();
      return {
        data: { ...totals, ...(state.enabled && { memories: state.notes.length }) },
        summary: totals.conversations + ' 个会话 · ' + totals.userMessages + ' 条用户消息',
      };
    },
  });
  return { tools, overview, restore };
}
