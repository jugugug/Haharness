import { defineTool, ToolError, toolset } from '@haharness/ability';
import { effectiveSkipFiles, revisionsOf, type Material, type Message } from './protocol.js';
import { checkMaterialCapacity } from './validate.js';

export interface ActiveMaterial {
  part: Material;
  origin?: string;
}

export interface VerifiedImageRef {
  readonly ref: string;
  readonly key: string;
  readonly title: string;
  readonly location?: string;
  readonly origin?: string;
  readonly imageUrl: string;
  readonly fromSession: boolean;
}

export function attachments(
  eligible: readonly [Message, Message][],
  previous: string | undefined,
  user: Message,
  answer: Message,
  refresh: (parts: readonly ActiveMaterial[]) => void,
  nativeVision = true,
) {
  const fresh: ActiveMaterial[] = [
    ...(user.materials ?? []).map((part) => ({ part })),
    ...revisionsOf(answer).flatMap((rev, idx) =>
      (rev.materials ?? []).map((part) => ({ part, origin: `第 ${idx + 1} 次追加` }))),
  ];
  const allAvailable: { source: string; revision?: string; index: number; part: Material }[] = eligible.slice().reverse().flatMap(([q, reply]) => [
    ...revisionsOf(reply).slice().reverse().flatMap((rev) =>
      rev.materials?.flatMap((part, index) => part.reusable && !part.message
        ? [{ source: q.id, revision: rev.id, index, part }] : []) ?? []),
    ...(q.materials?.flatMap((part, index) => part.reusable && !part.message
      ? [{ source: q.id, index, part }] : []) ?? []),
  ]);
  let sessionFilesAllowed = !effectiveSkipFiles(user, answer);
  let hadAttached = fresh.some((f) => !f.part.message);
  const chosen = new Set<number>();
  const effects = { network: false, writes: false };

  // 为每张获准图片签发本任务稳定的宿主校验引用（img1, img2...），绝不暴露或接受任意本机路径。
  const refByPart = new WeakMap<Material, { ref: string; key: string }>();
  let nextImageSeq = 0;
  function ensureImageIdentity(part: Material) {
    let existing = refByPart.get(part);
    if (!existing) {
      const seq = ++nextImageSeq;
      existing = { ref: 'img' + seq, key: `${part.attachment ?? 'part'}:${seq}:${part.title}` };
      refByPart.set(part, existing);
    }
    return existing;
  }

  const activeReused = () => sessionFilesAllowed ? [...chosen].map((id) => allAvailable[id]!) : [];
  const current = (): ActiveMaterial[] => [
    ...fresh,
    ...activeReused().map((r) => ({ part: r.part, origin: '本会话复用' })),
  ];
  function imageRefFor(part: Material): string | undefined {
    if (!part.imageUrl) return undefined;
    const allowed = current().some((item) => item.part === part);
    if (!allowed) return undefined;
    return ensureImageIdentity(part).ref;
  }
  function images(): VerifiedImageRef[] {
    const out: VerifiedImageRef[] = [];
    for (const item of fresh) {
      if (!item.part.imageUrl) continue;
      const { ref, key } = ensureImageIdentity(item.part);
      out.push({
        ref,
        key,
        title: item.part.title,
        ...(item.part.location && { location: item.part.location }),
        ...(item.origin && { origin: item.origin }),
        imageUrl: item.part.imageUrl,
        fromSession: false,
      });
    }
    for (const r of activeReused()) {
      if (!r.part.imageUrl) continue;
      const { ref, key } = ensureImageIdentity(r.part);
      out.push({
        ref,
        key,
        title: r.part.title,
        ...(r.part.location && { location: r.part.location }),
        origin: '本会话复用',
        imageUrl: r.part.imageUrl,
        fromSession: true,
      });
    }
    return out;
  }

  function use(ids: number[]) {
    if (!sessionFilesAllowed) throw new ToolError('本轮已取消使用会话资料');
    const next = [...new Set([...chosen, ...ids])];
    const rows = next.map((id) => allAvailable[id]!);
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
    hadAttached = true;
    ids.forEach((i) => chosen.add(i));
    refresh(current());
  }
  const recent = sessionFilesAllowed ? allAvailable.flatMap((r, i) => r.source === previous ? [i] : []) : [];
  let automatic = !fresh.length && recent.length > 0;
  if (automatic) {
    try { use(recent); }
    catch { automatic = false; }
  }
  const tools = !allAvailable.length ? [] : toolset(
    defineTool({
      id: 'attachment.list', title: '查看会话资料', effects,
      description: '列出本会话允许继续使用的文件片段，最近的在前。已附带的内容可直接看，其他内容用 attachment.read。',
      fields: { offset: { type: 'integer', minimum: 0, maximum: 100000, optional: true } },
      execute({ offset = 0 }) {
        if (!sessionFilesAllowed) throw new ToolError('本轮已取消使用会话资料');
        const items = allAvailable.slice(offset, offset + 10).map(({ part }, i) => ({
          id: offset + i + 1, title: part.title.slice(0, 100), location: part.location?.slice(0, 80), image: !!part.imageUrl,
          attached: chosen.has(offset + i),
          ...(!nativeVision && part.imageUrl && chosen.has(offset + i) ? { imageRef: imageRefFor(part) } : {}),
        }));
        return { data: { items, nextOffset: offset + items.length < allAvailable.length ? offset + items.length : null },
          summary: '列出 ' + items.length + ' 个可用片段' };
      },
    }),
    defineTool({
      id: 'attachment.read', title: '重新阅读会话资料', effects,
      description: nativeVision
        ? '按 attachment.list 的 id 将片段加入下一次推理的用户消息，图片直接看图。仅限本会话。'
        : '按 attachment.list 的 id 将片段加入当前任务范围；若为图片将返回校验后的 imageRef，供 vision.inspect 辅助识图。仅限本会话。',
      fields: { id: { type: 'integer', minimum: 1, maximum: 100000 } },
      execute({ id }) {
        if (!sessionFilesAllowed) throw new ToolError('本轮已取消使用会话资料');
        const entry = allAvailable[id - 1];
        if (!entry) throw new ToolError('资料不可用');
        use([id - 1]);
        automatic = false;
        const imageRef = !nativeVision && entry.part.imageUrl ? imageRefFor(entry.part) : undefined;
        return {
          data: {
            attached: true,
            number: fresh.length + [...chosen].indexOf(id - 1) + 1,
            ...(imageRef && { imageRef }),
          },
          summary: '已附带 · ' + entry.part.title.slice(0, 80),
        };
      },
    }),
  );
  return {
    tools,
    current,
    images,
    imageRefFor,
    freshCurrent: (): ActiveMaterial[] => [...fresh],
    canFallback: () => automatic && sessionFilesAllowed && chosen.size > 0,
    hasAvailable: () => sessionFilesAllowed && allAvailable.length > 0,
    hasReusableImages: () => sessionFilesAllowed && allAvailable.some((r) => !!r.part.imageUrl),
    hasAnyReusable: () => allAvailable.length > 0,
    hasAttachedFiles: () => fresh.some((f) => !f.part.message) || (sessionFilesAllowed && chosen.size > 0),
    hadAttachedFiles: () => hadAttached || fresh.some((f) => !f.part.message) || chosen.size > 0,
    setSkipFiles(skip: boolean) {
      if (skip) {
        sessionFilesAllowed = false;
        automatic = false;
        chosen.clear();
        delete answer.reused;
        refresh(current());
      } else {
        sessionFilesAllowed = true;
      }
    },
    checkAdd(incoming: readonly Material[], skipSessionFiles?: boolean) {
      const base = skipSessionFiles ? fresh : current();
      checkMaterialCapacity([...base.map((c) => c.part), ...incoming]);
    },
    addFresh(incoming: readonly Material[], origin: string) {
      if (!incoming.length) return;
      for (const part of incoming) {
        fresh.push({ part, origin });
        if (!part.message) hadAttached = true;
      }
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
