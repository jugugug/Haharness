import { defineTool, ToolError, toolset } from '@haharness/ability';
import { revisionsOf, type Material, type Message } from './protocol.js';
import { checkMaterialCapacity } from './validate.js';

export interface ActiveMaterial {
  part: Material;
  origin?: string;
}

export function attachments(
  eligible: readonly [Message, Message][],
  previous: string | undefined,
  user: Message,
  answer: Message,
  refresh: (parts: readonly ActiveMaterial[]) => void,
) {
  const fresh: ActiveMaterial[] = [
    ...(user.materials ?? []).map((part) => ({ part })),
    ...revisionsOf(answer).flatMap((rev, idx) =>
      (rev.materials ?? []).map((part) => ({ part, origin: `第 ${idx + 1} 次追加` }))),
  ];
  const available: { source: string; revision?: string; index: number; part: Material }[] = user.skipFiles ? [] : eligible.slice().reverse().flatMap(([q, reply]) => [
    ...revisionsOf(reply).slice().reverse().flatMap((rev) =>
      rev.materials?.flatMap((part, index) => part.reusable && !part.message
        ? [{ source: q.id, revision: rev.id, index, part }] : []) ?? []),
    ...(q.materials?.flatMap((part, index) => part.reusable && !part.message
      ? [{ source: q.id, index, part }] : []) ?? []),
  ]);
  const chosen = new Set<number>();
  const effects = { network: false, writes: false };
  const activeReused = () => [...chosen].map((id) => available[id]!);
  const current = (): ActiveMaterial[] => [
    ...fresh,
    ...activeReused().map((r) => ({ part: r.part, origin: '本会话复用' })),
  ];
  function use(ids: number[]) {
    const next = [...new Set([...chosen, ...ids])];
    const rows = next.map((id) => available[id]!);
    const parts = [...fresh.map((f) => f.part), ...rows.map((r) => r.part)];
    if (parts.length > 16 || parts.filter((p) => p.imageUrl).length > 4 ||
        parts.reduce((n, p) => n + p.text.length, 0) > 12000) throw new ToolError('本轮资料已满，请分次读取');
    answer.reused = rows.map(({ source, revision, index, part }) => ({
      source,
      ...(revision && { revision }),
      index,
      title: part.title,
      ...(part.location && { location: part.location }),
    }));
    answer.localOnly = true;
    ids.forEach((i) => chosen.add(i));
    refresh(current());
  }
  const recent = available.flatMap((r, i) => r.source === previous ? [i] : []);
  let automatic = !fresh.length && recent.length > 0;
  if (automatic) {
    try { use(recent); }
    catch { automatic = false; }
  }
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
  return {
    tools,
    current,
    hasAvailable: () => available.length > 0,
    hasAttachedFiles: () => fresh.some((f) => !f.part.message) || chosen.size > 0,
    checkAdd(incoming: readonly Material[]) {
      checkMaterialCapacity([...current().map((c) => c.part), ...incoming]);
    },
    addFresh(incoming: readonly Material[], origin: string) {
      if (!incoming.length) return;
      for (const part of incoming) fresh.push({ part, origin });
      refresh(current());
    },
    fallback() {
      if (!automatic) return false;
      automatic = false;
      chosen.clear();
      delete answer.reused;
      refresh(current());
      return true;
    },
  };
}
