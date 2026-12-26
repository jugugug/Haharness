import { defineTool, ToolError, toolset } from '@haharness/ability';
import type { Material, Message } from './protocol.js';

export function attachments(sources: Message[], previous: string | undefined, user: Message, answer: Message,
  refresh: (parts: Material[]) => void) {
  const fresh = user.materials ?? [];
  const available = user.skipFiles ? [] : sources.slice().reverse().flatMap((q) =>
    q.materials?.flatMap((part, index) => part.reusable && !part.message
      ? [{ source: q.id, index, part }] : []) ?? []);
  const chosen = new Set<number>();
  const effects = { network: false, writes: false };
  function use(ids: number[]) {
    const next = [...new Set([...chosen, ...ids])];
    const rows = next.map((id) => available[id]!);
    const parts = [...fresh, ...rows.map((r) => r.part)];
    if (parts.length > 16 || parts.filter((p) => p.imageUrl).length > 4 ||
        parts.reduce((n, p) => n + p.text.length, 0) > 12000) throw new ToolError('本轮资料已满，请分次读取');
    answer.reused = rows.map(({ source, index, part }) => ({ source, index, title: part.title,
      ...(part.location && { location: part.location }) }));
    answer.localOnly = true;
    ids.forEach((i) => chosen.add(i));
    refresh(parts);
  }
  const recent = available.flatMap((r, i) => r.source === previous ? [i] : []);
  let automatic = !fresh.length && recent.length > 0;
  if (automatic) use(recent);
  const tools = !available.length ? [] : toolset(
    defineTool({
      id: 'attachment.list', title: '查看会话资料', effects,
      description: '列出本会话允许继续使用的文件片段，最近的在前。已附带的内容可直接看，其他内容用 attachment.read。',
      fields: { offset: { type: 'integer', minimum: 0, maximum: 100000, optional: true } },
      execute({ offset = 0 }) {
        const items = available.slice(offset, offset + 10).map(({ part }, i) => ({
          id: offset + i + 1, title: part.title.slice(0, 100), location: part.location?.slice(0, 80), image: !!part.imageUrl,
          attached: chosen.has(offset + i),
        }));
        return { data: { items, nextOffset: offset + items.length < available.length ? offset + items.length : null },
          summary: '列出 ' + items.length + ' 个可用片段' };
      },
    }),
    defineTool({
      id: 'attachment.read', title: '重新阅读会话资料', effects,
      description: '按 attachment.list 的 id 将片段加入下一次推理的用户消息，图片直接看图。仅限本会话。',
      fields: { id: { type: 'integer', minimum: 1, maximum: 100000 } },
      execute({ id }) {
        const entry = available[id - 1];
        if (!entry) throw new ToolError('资料不可用');
        use([id - 1]);
        automatic = false;
        return { data: { attached: true, number: fresh.length + [...chosen].indexOf(id - 1) + 1 },
          summary: '已附带 · ' + entry.part.title.slice(0, 80) };
      },
    }),
  );
  return { tools, fallback() {
    if (!automatic) return false;
    automatic = false;
    chosen.clear();
    delete answer.reused;
    refresh(fresh);
    return true;
  } };
}
