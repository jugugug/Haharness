import { rankRecords } from '@haharness/memory';
import { defineTool, ToolError, toolset } from '@haharness/ability';
import { categories, revisionsOf, type Message, type NotebookState } from './protocol.js';
import { pageFields } from '@haharness/memory';
import { hasLocalFileDerivation, type historyCandidates } from './recall.js';

type Entry = {
  kind: 'history' | 'note'; id: string; scope: string; title: string; text: string; updated: number;
  localOnly?: boolean;
};
const effects = { writes: false, network: false, independent: true };

// 本会话的可用轮次由组装请求时确定，不能从数据库重新取回编辑后已丢弃的未来消息。
export function recallTools(thread: string, earlier: [Message, Message][],
  snapshot: () => NotebookState, history: () => ReturnType<typeof historyCandidates>,
  excluded: () => Set<string>, issue: (key: string) => string, refs: Map<string, string>,
  unfinished: [Message, Message][] = [], onLocalOnly?: () => void) {
  function rows(scope: string) {
    const state = snapshot();
    const entries: Entry[] = [];
    if (!['all','current','history','memory'].includes(scope)) throw new ToolError('未知范围');
    if (scope === 'memory' && !state.enabled || scope === 'history' && !state.history)
      throw new ToolError('未授权该范围');
    if ((scope === 'memory' || scope === 'all') && state.enabled)
      for (const n of state.notes) entries.push({ kind: 'note', scope: 'memory', id: n.id, text: n.text,
        title: categories[n.category], updated: n.updated });
    if (scope === 'current' || scope === 'all') {
      const blocked = excluded();
      for (const [q, a] of earlier) {
        if (blocked.has(q.id) || blocked.has(a.id) || a.privateTurn || a.memoryEvent || a.detached) continue;
        entries.push({ kind: 'history', scope: thread, id: q.id, title: '本会话', updated: q.updated,
          text: '用户：' + q.content + '\n助手：' + a.content,
          ...(hasLocalFileDerivation(q, a) && { localOnly: true }) });
      }
      for (const [q, a] of unfinished) {
        if (blocked.has(q.id) || blocked.has(a.id) || a.privateTurn || a.memoryEvent || a.detached) continue;
        const revs = revisionsOf(a);
        const promptText = [q.content, ...revs.map((r) => r.text)].join('\n');
        const replyText = a.content.trim() || [...revs].reverse().find((r) => !r.beforeDetached && r.before?.trim())?.before?.trim() || '';
        entries.push({ kind: 'history', scope: thread, id: q.id, title: '本会话（未完成）', updated: a.updated,
          text: '用户：' + promptText + (replyText ? '\n助手（未完成）：' + replyText : ''),
          ...(hasLocalFileDerivation(q, a) && { localOnly: true }) });
      }
    }
    if ((scope === 'history' || scope === 'all') && state.history)
      for (const r of history()) entries.push({ kind: 'history', scope: r.scope, id: r.id, title: r.title,
        updated: r.updated, text: '用户：' + r.q.content + '\n助手：' + r.response });
    return entries;
  }
  const key = (e: Entry) => (e.kind === 'note' ? 'note:' : 'turn:') + e.id;
  const source = ({ kind, id, scope, updated }: Entry) => ({ kind, id, scope, updated });
  const area = (e: Entry) => e.kind === 'note' ? 'memory' : e.scope === thread ? 'current' : 'history';
  const issued = new Map<string, { scope: string; updated: number; text: string }>();
  // 检查点只保留引用。按当前授权和版本重建短摘录，不信任旧响应。
  function restore(evidence: NonNullable<Message['evidence']>) {
    const current = new Map(rows('all').map(row => [key(row), row]));
    const excerpts: { ref: string; excerpt: string }[] = [];
    for (const item of evidence) {
      if (item.kind === 'web') continue;
      const row = current.get((item.kind === 'note' ? 'note:' : 'turn:') + item.id);
      if (!row || row.updated !== item.updated) throw new ToolError('原来源已变化，请重新检索');
      if (row.localOnly) onLocalOnly?.();
      const ref = issue(key(row));
      issued.set(ref, { scope: area(row), updated: row.updated, text: row.text });
      excerpts.push({ ref, excerpt: row.text.slice(0, 120) });
      delete item.cited;
    }
    return excerpts.slice(-40);
  }
  const tools = toolset(
    defineTool({
      id: 'recall.search', title: '查找记忆与对话', effects,
      terms: ['以前', '上次', '过去的决定', '聊天记录', '之前讨论'],
      description: '仅查用户的个人记忆和聊天历史，无法查询独立业务记录。找以前聊过的内容、作品、决定或记忆时优先用此工具。默认合并已授权来源，省略关键词按时间列举，原文用 recall.read。',
      fields: { query: { type: 'string', maxLength: 160, optional: true },
        scope: { type: 'string', maxLength: 10, optional: true, description: 'all 默认，current 本会话，memory 个人记忆，history 其他会话' },
        ...pageFields },
      execute({ query = '', scope = 'all', offset = 0, limit = 5 }) {
        const hits = rankRecords(rows(scope), { text: query, limit: 1000 });
        const page = hits.slice(offset, offset + limit).map((hit) => hit.record);
        if (page.some((e) => e.localOnly)) onLocalOnly?.();
        const items = page.map((e) => {
          const ref = issue(key(e));
          issued.set(ref, { scope: area(e), updated: e.updated, text: e.text });
          const index = Math.max(0, e.text.toLowerCase().indexOf(query.toLowerCase()) - 30);
          return { ref, scope: area(e), title: e.title.slice(0, 60), excerpt: e.text.slice(index, index + 110),
            length: e.text.length, date: new Date(e.updated).toISOString() };
        });
        return { data: { items, nextOffset: offset + items.length < hits.length ? offset + items.length : null },
          summary: '找到 ' + items.length + ' 条候选' + (offset ? ' · 从第 ' + (offset + 1) + ' 条起' : ''), sources: page.map(source) };
      },
    }),
    defineTool({
      id: 'recall.read', title: '回看原文', effects, description: '按 recall.search 返回的 ref 分页阅读。nextOffset 非空表示仍有后文。',
      fields: { ref: { type: 'string', maxLength: 12 }, offset: pageFields.offset,
        limit: { type: 'integer', minimum: 1, maximum: 1800, optional: true } },
      execute({ ref, offset = 0, limit = 1600 }) {
        const saved = issued.get(ref);
        const row = saved && rows(saved.scope).find((e) => refs.get(key(e)) === ref && e.updated === saved.updated && e.text === saved.text);
        if (!row) throw new ToolError('来源已变化或不可用，请重新检索');
        if (row.localOnly) onLocalOnly?.();
        const end = offset + limit;
        const nextOffset = end < row.text.length ? end : null;
        return { data: { ref, scope: area(row), content: row.text.slice(offset, end), nextOffset },
          summary: (row.scope === thread ? '本会话' : row.kind === 'note' ? '个人记忆' : '其他会话') +
            (nextOffset ? ' · 可继续翻页' : ' · 已读至结尾'), sources: [source(row)] };
      },
    }),
  );
  return { tools, restore };
}
