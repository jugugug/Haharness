import { rankRecords } from './recall.js';
import { defineTool, ToolError, toolset } from '@haharness/ability';
import { type Notebook } from './notebook.js';
import { categories, type Category, type MemoryWriteConfirmation, type Note, type Reference, type Section } from './personal.js';

export const unsafe = /密码|口令|验证码|身份证|银行卡|病历|疾病|宗教|政治倾向|住址|电话|手机号|密钥|secret|api[ _-]?key|password|token\s*[:=]|sk-[\w-]{10}|\d{10,}|\S+@\S+\.\S+/i;

const retentionRefusalZh = /(?:不要|不用|别|勿|切勿|禁止|不许|不可|不能|不想让你|无需)[^忘错漏，,。！？；;\n]{0,12}?(?:记住|记录|记下|记下来|记入|记到|记进|保存|存储|存下|存到|存进|写入记忆|留存)/;
const retentionRefusalShortZh = /(?:不要|不用|别|勿|切勿)(?:再)?[记存](?=$|[，,。！？；;\s])/;
const retentionRefusalEn = /\b(?:do\s+not|don't|never|stop)\b[^.!?,;\n]{0,24}\b(?:remember|save|store|record|memorize)\b/i;
const quotedCommandPattern = /(?:记住|记下|保存(?:到|为)?(?:长期)?(?:记忆|关于你|简介)|存入(?:长期)?记忆|\bremember\b|\bsave\s+(?:to|in)\s+memory\b)/i;

function outsideCodeBlocks(text: string): string[] {
  return text.split(/`{3}/).filter((_, i) => i % 2 === 0);
}

interface QuotedRange {
  start: number;
  end: number;
  inner: string;
}

const directionalQuoteClosers: Record<string, string> = { '“': '”', '「': '」', '『': '』', '‘': '’' };

/**
 * 在非代码块原文中解析配对与嵌套引文区间，用于引文与代码块隔离，避免引文内材料触发拒记或冒充用户指令。
 */
function findQuotedRanges(text: string): QuotedRange[] {
  const ranges: QuotedRange[] = [];
  const stack: { closer: string; start: number }[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const top = stack.at(-1);
    if (top && ch === top.closer) {
      stack.pop();
      if (!stack.length) {
        ranges.push({ start: top.start, end: i + 1, inner: text.slice(top.start + 1, i) });
      }
      continue;
    }
    const closer = directionalQuoteClosers[ch];
    if (closer) {
      stack.push({ closer, start: i });
      continue;
    }
    if (ch === '"' && !/\d/.test(text[i - 1] ?? '') && text.indexOf('"', i + 1) >= 0) {
      stack.push({ closer: '"', start: i });
    }
  }
  if (stack.length && stack[0]!.closer !== '"') {
    const start = stack[0]!.start;
    ranges.push({ start, end: text.length, inner: text.slice(start + 1) });
  }
  return ranges;
}

function maskRanges(text: string, ranges: readonly { start: number; end: number }[]): string {
  if (!ranges.length) return text;
  let out = '';
  let cursor = 0;
  for (const r of ranges) {
    if (r.start > cursor) out += text.slice(cursor, r.start);
    out += ' '.repeat(Math.max(0, r.end - Math.max(cursor, r.start)));
    cursor = Math.max(cursor, r.end);
  }
  if (cursor < text.length) out += text.slice(cursor);
  return out;
}

function isQuotedPassage(maskedWhole: string, q: QuotedRange): boolean {
  if (!maskedWhole.trim()) return true;
  if (/[。！？；;\n]|[.!?](?:\s|$)/.test(q.inner)) return true;
  if (quotedCommandPattern.test(q.inner)) return true;
  return false;
}

function hasUntrustedQuoteOrCode(text: string): boolean {
  if (text.includes('```')) return true;
  const ranges = findQuotedRanges(text);
  if (!ranges.length) return false;
  const masked = maskRanges(text, ranges);
  return ranges.some((q) => isQuotedPassage(masked, q));
}

// 按引文外子句识别明确拒绝记忆表达，拦截“别把这件事记住”“这条别存”等而不误伤“不要忘记蓝色”或引文材料。
export function noRetention(text: string) {
  for (const block of outsideCodeBlocks(text)) {
    const plain = maskRanges(block, findQuotedRanges(block));
    for (const seg of plain.split(/[，,。！？；;\n]+/)) {
      const s = seg.trim();
      if (!s) continue;
      if (retentionRefusalZh.test(s) || retentionRefusalShortZh.test(s) || retentionRefusalEn.test(s)) {
        return true;
      }
    }
  }
  return false;
}

export interface DeliveredUserInput {
  text: string;
  source: Reference;
}

/**
 * 校验可选 quote 的来源边界（不再强制要求逐字举证或机械语义重合）：
 * - 若省略 quote，直接由宿主关联最新实际送达的用户消息（不把整段对话复制到依据字段）；
 * - 若提供了 quote，检查其是否落入代码块或引文材料内（若仅出自代码块/引文材料则拒绝写入）；
 * - 命中非引文用户原文时绑定对应消息来源并保留简短原话用于本地追溯，否则忽略非原话字符串仅关联来源。
 */
function resolveOptionalQuote(
  inputs: readonly DeliveredUserInput[],
  rawQuote: string | undefined,
): { source: Reference; evidence?: string } {
  const latest = inputs.at(-1);
  if (!latest) throw new ToolError('缺少有效的本轮用户输入来源');
  const quote = rawQuote?.trim();
  if (!quote) return { source: latest.source };
  if (/[\r\n\0]/.test(quote) || unsafe.test(quote)) {
    throw new ToolError('未写入，只允许保存非敏感事实');
  }

  let matchedQuotedOnly = false;
  for (let i = inputs.length - 1; i >= 0; i--) {
    const item = inputs[i]!;
    let foundOutside = false;
    for (const block of outsideCodeBlocks(item.text)) {
      const ranges = findQuotedRanges(block);
      const masked = maskRanges(block, ranges);
      let idx = block.indexOf(quote);
      while (idx >= 0) {
        const end = idx + quote.length;
        const inPassage = ranges.some((q) => idx < q.end && end > q.start && isQuotedPassage(masked, q));
        if (!inPassage) {
          foundOutside = true;
          break;
        }
        matchedQuotedOnly = true;
        idx = block.indexOf(quote, idx + 1);
      }
      if (foundOutside) break;
    }
    if (foundOutside) return { source: item.source, evidence: quote };
    if (item.text.includes(quote)) matchedQuotedOnly = true;
  }

  if (matchedQuotedOnly) {
    throw new ToolError('未写入，引文或代码块材料内部的语句不能作为写入依据');
  }
  return { source: latest.source };
}

export const pageFields = {
  offset: { type: 'integer', minimum: 0, maximum: 10_000_000, optional: true, description: '后续页使用上次返回的 nextOffset' },
  limit: { type: 'integer', minimum: 1, maximum: 10, optional: true, description: '每页条数，默认 5' },
} as const;

export const memoryIds = Object.freeze({
  search: 'memory.search',
  read: 'memory.read',
  updateAbout: 'memory.update_about',
  save: 'memory.save',
  update: 'memory.update',
  forget: 'memory.forget',
});

export function memoryInvalidates(id: string) {
  return id === memoryIds.update || id === memoryIds.forget || id === memoryIds.updateAbout;
}

export interface MemoryChange {
  label: string;
  added?: string;
  section?: Section;
  forgotten?: boolean;
}

export interface MemoryTask {
  /** 向后兼容单轮输入；提供 userInputs 时始终以动态实际送达列表为准。 */
  question?: string;
  source?: Reference;
  userInputs?: () => readonly DeliveredUserInput[];
  issue: (key: string) => string;
  refs: ReadonlyMap<string, string>;
  onChange?: (change: MemoryChange) => void;
  confirm?: (note: Note, signal: AbortSignal) => Promise<boolean>;
  confirmWrite?: (request: MemoryWriteConfirmation, signal: AbortSignal) => Promise<boolean>;
  /** 本次实际模型请求是否完整包含了当前已有「关于你」简介（空简介可正常创建）。 */
  aboutComplete?: () => boolean;
}

export function memoryTools(book: Notebook, task: MemoryTask) {
  const { issue, refs } = task;
  const fallbackInputs: DeliveredUserInput[] = task.question !== undefined && task.source
    ? [{ text: task.question, source: task.source }]
    : [];
  const deliveredInputs = (): readonly DeliveredUserInput[] => task.userInputs ? task.userInputs() : fallbackInputs;
  const isPrivateTurn = () => deliveredInputs().some((u) => noRetention(u.text));
  const hasUntrustedInput = () => deliveredInputs().some((u) => hasUntrustedQuoteOrCode(u.text));

  let approvedDeletion: { id: string; updated: number; revision: string } | undefined;
  let approvedWrite: { token: string; revision: string } | undefined;

  const read = { writes: false, network: false, independent: true };
  const write = { writes: true, network: false };
  const ref = { type: 'string', maxLength: 12 } as const;
  const textField = {
    type: 'string',
    maxLength: 400,
    description: '精简客观的具体事实，忠实保留主语、否定与限定语义',
  } as const;
  const quoteField = {
    type: 'string',
    maxLength: 600,
    optional: true,
    description: '可选：辅助本地追溯的简短本轮用户原话，可省略',
  } as const;
  const categoryField = {
    type: 'string',
    maxLength: 16,
    optional: true,
    description: 'project（项目或具体资料）、other（其他，默认）',
  } as const;

  let revision = book.read().revision;
  const touched = new Set<string>();
  const modified = new Set<string>();
  const issuedVersion = new Map<string, number>();

  function current() {
    const state = book.read();
    if (state.revision !== revision) throw new ToolError('记忆已在其他地方变更，请重新发送');
    return state;
  }
  function enabled() {
    const state = current();
    if (!state.enabled) throw new ToolError('个人记忆已关闭');
    return state;
  }
  function resolve(key: string) {
    const note = enabled().notes.find((n) => refs.get('note:' + n.id) === key);
    if (!note) throw new ToolError('引用无效，请先检索本轮记忆');
    const expected = issuedVersion.get(key);
    if (expected !== undefined && note.updated !== expected) {
      throw new ToolError('目标记忆已更新，请重新检索后再操作');
    }
    return note;
  }
  function record(label: string, note: Note, added = false, forgotten = false) {
    revision = book.read().revision;
    touched.add(note.id);
    if (!added) modified.add(note.id);
    task.onChange?.({ label, section: note.section, ...(added && { added: note.id }), ...(forgotten && { forgotten }) });
    return {
      data: {
        changed: true,
        message: label,
        section: note.section,
        category: note.category,
        origin: note.origin,
      },
      summary: label,
    };
  }

  function writeToken(id: string, args: Readonly<Record<string, unknown>>): string {
    return JSON.stringify([id, args.ref ?? null, args.text ?? null, args.category ?? null, args.quote ?? null]);
  }

  function consumeWriteApproval(id: string, args: Readonly<Record<string, unknown>>): boolean {
    const expected = writeToken(id, args);
    const matched = approvedWrite?.token === expected && approvedWrite.revision === revision;
    approvedWrite = undefined;
    return matched;
  }

  function checkSensitive(text: string, inputs: readonly DeliveredUserInput[], allowNewlines = false) {
    if ((!allowNewlines && /[\r\n\0]/.test(text)) || text.includes('\0') ||
        unsafe.test(text) || inputs.some((u) => unsafe.test(u.text))) {
      throw new ToolError('未写入，只允许保存非敏感事实');
    }
  }

  function prepareNoteWrite(
    value: string,
    quoteValue: string | undefined,
    type: string | undefined,
    old?: Note,
  ) {
    const state = enabled();
    if (isPrivateTurn()) throw new ToolError('本轮用户要求不保存记忆');
    const inputs = deliveredInputs();
    const summary = value.trim();
    if (summary.length < 2) throw new ToolError('未写入，内容过短');
    checkSensitive(summary, inputs, false);
    const { source, evidence } = resolveOptionalQuote(inputs, quoteValue);

    if (old && touched.has(old.id)) throw new ToolError('该条记忆本轮已经处理');
    if (type !== undefined && !Object.hasOwn(categories, type)) throw new ToolError(categoryField.description);

    const targetCategory: Category = (type as Category | undefined) ?? old?.category ?? 'other';
    if (old && old.category !== 'other' && targetCategory !== 'other' && targetCategory !== old.category) {
      throw new ToolError('未更新，不能跨类别改写已有记录，请确认目标或新建保存');
    }
    const needsConfirm = !state.learn || hasUntrustedInput() || old?.origin === 'manual';
    return { state, summary, source, evidence, targetCategory, old, needsConfirm };
  }

  function prepareAboutWrite(nextTextRaw: string, quoteRaw: string | undefined) {
    const state = enabled();
    if (isPrivateTurn()) throw new ToolError('本轮用户要求不保存记忆');
    if (state.about.trim() && task.aboutComplete && !task.aboutComplete()) {
      throw new ToolError('未更新，当前「关于你」简介未完整进入本次对话上下文，为避免丢失未展示的原内容，禁止覆盖简介。请提示用户在「设置 → 个性化」中直接编辑完整简介。');
    }
    const inputs = deliveredInputs();
    const nextBio = nextTextRaw.replace(/\r\n?/g, '\n').trim();
    if (nextBio.length > 0 && nextBio.length < 2) throw new ToolError('未写入，简介内容过短');
    checkSensitive(nextBio, inputs, true);
    const { source, evidence } = resolveOptionalQuote(inputs, quoteRaw);
    const check = book.inspectAboutUpdate(nextBio);
    const needsConfirm = check.changed && (
      !state.learn ||
      hasUntrustedInput() ||
      check.clearing ||
      check.missingManual.length > 0 ||
      check.revivedRemoved.length > 0
    );
    return { state, nextBio, source, evidence, check, needsConfirm };
  }

  function remember(
    id: string,
    args: Readonly<Record<string, unknown>>,
    value: string,
    quoteValue: string | undefined,
    type: string | undefined,
    old?: Note,
  ) {
    const confirmed = consumeWriteApproval(id, args);
    const { state, summary, source, evidence, targetCategory, needsConfirm } = prepareNoteWrite(value, quoteValue, type, old);
    if (needsConfirm && !confirmed) {
      throw new ToolError(
        !state.learn
          ? '自动了解已关闭，需经用户确认后才能写入记忆'
          : old?.origin === 'manual'
            ? '该条记录由用户手动维护，变更需经用户确认'
            : '当前消息包含引文或代码块材料，写入记忆需经用户确认',
      );
    }

    let note: Note | undefined;
    try {
      note = book.remember(state, {
        text: summary,
        ...(evidence && { evidence }),
        origin: confirmed ? 'explicit' : 'learned',
        source,
        old,
        section: 'memory',
        category: targetCategory,
        confirmed,
      });
    } catch (err) {
      throw new ToolError(err instanceof Error ? err.message : '未能写入记忆');
    }
    if (!note) return { data: { changed: false, message: '已有相同记忆' }, summary: '已有相同记忆，未重复写入' };
    return record(old ? '已更新记忆' : '已保存记忆', note, !old);
  }

  function updateAboutBio(args: Readonly<Record<string, unknown>>, nextTextRaw: string, quoteRaw: string | undefined) {
    const confirmed = consumeWriteApproval(memoryIds.updateAbout, args);
    const { state, nextBio, source, evidence, check, needsConfirm } = prepareAboutWrite(nextTextRaw, quoteRaw);
    if (!check.changed) {
      return { data: { changed: false, message: '关于你已是最新内容' }, summary: '关于你无需更新' };
    }
    if (needsConfirm && !confirmed) {
      throw new ToolError(
        !state.learn
          ? '自动了解已关闭，需经用户确认后才能更新简介'
          : check.missingManual.length > 0
            ? `用户已手动修改过「关于你」（如“${check.missingManual[0]}”），变更手改内容需经用户确认`
            : check.revivedRemoved.length > 0
              ? '简介不能恢复用户已移除或纠正的旧内容'
              : '当前简介变更需经用户确认',
      );
    }

    let outcome;
    try {
      outcome = book.updateAbout(state, {
        text: nextBio,
        ...(evidence && { evidence }),
        origin: confirmed ? 'explicit' : 'learned',
        source,
        confirmed,
      });
    } catch (err) {
      throw new ToolError(err instanceof Error ? err.message : '未能更新关于你');
    }

    if (!outcome.changed) {
      return { data: { changed: false, message: '关于你已是最新内容' }, summary: '关于你无需更新' };
    }

    revision = book.read().revision;
    const label = !outcome.existsNow ? '已清空关于你' : '已更新关于你';
    task.onChange?.({ label, section: 'about', ...(!outcome.existsNow && { forgotten: true }) });
    return {
      data: {
        changed: true,
        section: 'about',
        existedBefore: outcome.existedBefore,
        existsNow: outcome.existsNow,
        message: label,
      },
      summary: label,
    };
  }

  const tools = toolset(
    defineTool({
      id: memoryIds.search, title: '搜索记忆', effects: read,
      description: '检索按需保存的具体记忆（一般回忆用 recall.search），省略 query 列出全部。更新或遗忘前先取 ref。',
      fields: {
        query: { type: 'string', maxLength: 160, optional: true },
        ...pageFields,
      },
      execute({ query = '', offset = 0, limit = 5 }) {
        // 只检索已核定的按需记忆正文与分类，不索引原始依据快照，防止其他条目的重叠依据在删改后带回旧信息。
        const notes = enabled().notes
          .map((n) => ({
            ...n,
            scope: 'user',
            raw: n,
            title: categories[n.category] + ' ' + n.category + ' 记忆 memory',
          }));
        const hits = rankRecords(notes, { text: query, limit: 1000 }, 'search');
        const items = hits.slice(offset, offset + limit).map((hit) => hit.record.raw);
        return {
          data: {
            items: items.map((n) => {
              const r = issue('note:' + n.id);
              issuedVersion.set(r, n.updated);
              return {
                ref: r,
                sourceType: '已保存事实·记忆',
                section: n.section,
                category: n.category,
                origin: n.origin,
                excerpt: n.text.slice(0, 140),
              };
            }),
            nextOffset: offset + items.length < hits.length ? offset + items.length : null,
          },
          summary: '找到 ' + items.length + ' 条记忆',
          sources: items.map((n) => ({ kind: 'note', id: n.id, updated: n.updated })),
        };
      },
    }),
    defineTool({
      id: memoryIds.read, title: '阅读记忆', effects: read,
      description: '按本轮 ref 阅读完整按需记忆正文。',
      fields: { ref },
      execute(input) {
        const note = resolve(input.ref);
        return {
          data: {
            sourceType: '已保存事实·记忆',
            section: note.section,
            category: note.category,
            origin: note.origin,
            text: note.text,
          },
          summary: '已读取 1 条记忆',
          sources: [{ kind: 'note', id: note.id, updated: note.updated }],
        };
      },
    }),
    defineTool({
      id: memoryIds.updateAbout, title: '更新关于你', effects: write,
      fields: {
        text: {
          type: 'string',
          maxLength: 4000,
          description: '更新后的完整「关于你」简介（几个自然段，精简连贯；保留已有受信任背景与用户手改内容）',
        },
        quote: quoteField,
      },
      description: '维护「关于你」用户简介（称呼、长期身份、主要工作、长期目标与稳定偏好），持续整合去重与更新过时信息。项目代号、设备参数或具体备忘改用 memory.save。无值得更新的新信息勿调用。',
      execute: (input) => updateAboutBio(input, input.text, input.quote),
    }),
    defineTool({
      id: memoryIds.save, title: '保存记忆', effects: write,
      fields: { text: textField, quote: quoteField, category: categoryField },
      description: '保存具体事实到按需记忆（如项目代号、设备参数、路径或备忘等，不默认带入无关对话）。个人整体简介用 memory.update_about。可自然概括（quote 可省略），不存已知、他人、假设、临时与敏感信息。',
      execute: (input) => remember(memoryIds.save, input, input.text, input.quote, input.category),
    }),
    defineTool({
      id: memoryIds.update, title: '更新记忆', effects: write,
      fields: { ref, text: textField, quote: quoteField, category: categoryField },
      description: '更新已检索的按需记忆记录。修改用户手动维护的记录时需用户确认。',
      execute: (input) => remember(memoryIds.update, input, input.text, input.quote, input.category, resolve(input.ref)),
    }),
    defineTool({
      id: memoryIds.forget, title: '遗忘记忆', effects: write, fields: { ref },
      description: '仅在用户明确要求遗忘单条按需记忆时先检索并按 ref 删除，目标不明确先澄清，禁止批量删除。',
      execute(input) {
        const note = deletion(input.ref);
        if (!approvedDeletion || approvedDeletion.id !== note.id ||
            approvedDeletion.updated !== note.updated || approvedDeletion.revision !== revision) {
          throw new ToolError('未确认删除');
        }
        approvedDeletion = undefined;
        book.change(revision, { type: 'delete', id: note.id });
        const receipt = record('已删除记忆', note, false, true);
        return {
          ...receipt,
          data: {
            ...receipt.data,
            existedBefore: true,
            existsNow: false,
            message: '已核实目标先前存在，经用户确认后删除成功。后续查不到该记录是删除的结果。',
          },
        };
      },
    }),
  );

  function deletion(key: string) {
    const note = resolve(key);
    if (touched.has(note.id)) {
      throw new ToolError('该条记忆本轮已经处理');
    }
    return note;
  }

  async function approveDeletion(key: string, signal: AbortSignal) {
    approvedDeletion = undefined;
    const note = deletion(key);
    if (!await task.confirm?.(note, signal) || signal.aborted) return false;
    const rechecked = deletion(key);
    if (rechecked.id !== note.id || rechecked.updated !== note.updated) return false;
    approvedDeletion = { id: note.id, updated: note.updated, revision };
    return true;
  }

  function policy(id: string, args?: Readonly<Record<string, unknown>>): boolean | 'ask' {
    if (!book.read().enabled) return false;
    if (id === memoryIds.search || id === memoryIds.read) return true;
    if (id === memoryIds.forget) return args ? 'ask' : true;
    if (id !== memoryIds.save && id !== memoryIds.update && id !== memoryIds.updateAbout) return false;
    if (!args) return book.read().learn ? true : 'ask';
    try {
      if (id === memoryIds.save) {
        return prepareNoteWrite(String(args.text ?? ''), args.quote as string | undefined, args.category as string | undefined).needsConfirm ? 'ask' : true;
      }
      if (id === memoryIds.update) {
        const old = resolve(String(args.ref ?? ''));
        return prepareNoteWrite(String(args.text ?? ''), args.quote as string | undefined, args.category as string | undefined, old).needsConfirm ? 'ask' : true;
      }
      return prepareAboutWrite(String(args.text ?? ''), args.quote as string | undefined).needsConfirm ? 'ask' : true;
    } catch {
      // 参数或前置条件不满足时直接交由 execute 返回确定性 ToolError，避免弹出无效确认框。
      return true;
    }
  }

  async function approve(id: string, args: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<boolean> {
    if (id === memoryIds.forget) return approveDeletion(String(args.ref ?? ''), signal);
    approvedWrite = undefined;
    let request: MemoryWriteConfirmation;
    let oldId: string | undefined;
    let oldUpdated: number | undefined;

    if (id === memoryIds.save) {
      const prepared = prepareNoteWrite(String(args.text ?? ''), args.quote as string | undefined, args.category as string | undefined);
      request = {
        action: 'save',
        revision: prepared.state.revision,
        after: prepared.summary,
        category: prepared.targetCategory,
      };
    } else if (id === memoryIds.update) {
      const old = resolve(String(args.ref ?? ''));
      const prepared = prepareNoteWrite(String(args.text ?? ''), args.quote as string | undefined, args.category as string | undefined, old);
      oldId = old.id;
      oldUpdated = old.updated;
      request = {
        action: 'update',
        revision: prepared.state.revision,
        before: old.text,
        after: prepared.summary,
        category: prepared.targetCategory,
        note: old.id,
        updated: old.updated,
      };
    } else if (id === memoryIds.updateAbout) {
      const prepared = prepareAboutWrite(String(args.text ?? ''), args.quote as string | undefined);
      request = {
        action: 'update_about',
        revision: prepared.state.revision,
        ...(prepared.check.currentText && { before: prepared.check.currentText }),
        after: prepared.check.nextText,
      };
    } else {
      return false;
    }

    if (!await task.confirmWrite?.(request, signal) || signal.aborted) return false;
    // 确认后复查版本，避免确认期间设置页修改被覆盖。
    const latest = enabled();
    if (latest.revision !== request.revision) throw new ToolError('记忆已在其他地方变更，请重新发送');
    if (oldId !== undefined) {
      const latestNote = latest.notes.find((n) => n.id === oldId);
      if (!latestNote || latestNote.updated !== oldUpdated) {
        throw new ToolError('目标记忆已更新，请重新检索后再操作');
      }
    }
    approvedWrite = { token: writeToken(id, args), revision: latest.revision };
    return true;
  }

  function available(id: string, writable: boolean) {
    if (!book.read().enabled) return false;
    if (id === memoryIds.search || id === memoryIds.read) return true;
    if (!writable || isPrivateTurn()) return false;
    return id === memoryIds.forget || id === memoryIds.updateAbout || id === memoryIds.save || id === memoryIds.update;
  }

  return { tools, current, modified, available, policy, approve, approveDeletion };
}
