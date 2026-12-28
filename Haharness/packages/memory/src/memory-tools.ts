import { rankRecords } from './recall.js';
import { defineTool, ToolError, toolset } from '@haharness/ability';
import type { Notebook } from './notebook.js';
import { categories, suggestedSection, type Category, type Note, type Reference, type Section } from './personal.js';

export const unsafe = /密码|口令|验证码|身份证|银行卡|病历|疾病|宗教|政治倾向|住址|电话|手机号|密钥|secret|api[ _-]?key|password|token\s*[:=]|sk-[\w-]{10}|\d{10,}|\S+@\S+\.\S+/i;

const retentionRefusalZh = /(?:不要|不用|别|勿|切勿|禁止|不许|不可|不能|不想让你|无需)[^忘错漏，,。！？；;\n]{0,12}?(?:记住|记录|记下|记下来|记入|记到|记进|保存|存储|存下|存到|存进|写入记忆|留存)/;
const retentionRefusalShortZh = /(?:不要|不用|别|勿|切勿)(?:再)?[记存](?=$|[，,。！？；;\s])/;
const retentionRefusalEn = /\b(?:do\s+not|don't|never|stop)\b[^.!?,;\n]{0,24}\b(?:remember|save|store|record|memorize)\b/i;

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
 * 在完整非代码块原文中解析配对与嵌套引文区间（先识别引文再切句，确保跨句引文内的命令不会丢失左引号而误授权）。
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
  // 容错未闭合的中文方向引号，避免吞并单个 ASCII 英寸符号（如 15"）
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

// 明确保存/更正触发器（只在引号与代码块之外匹配；向右授权至句末，支持一次明确保存多项事实，不逆向授权触发器前的无关分句）。
const writeTriggerPattern = /(?:^|[，,：:\s])((?:请|麻烦|帮我|请你|请帮我|请将|请把|请为我|你|现在|顺便|还有|另外|please\s+)?(?:记住|记下|保存(?:到|为)?(?:长期)?(?:记忆|关于你)|存入(?:长期)?记忆|(?:更新|修改|更正|纠正)(?:我的)?[^，,。！？；;\n]{0,16}?(?:记忆|关于你|个人资料|背景|称呼|身份|偏好|项目|代号)|remember\b|save\s+(?:to|in)\s+memory\b|update\s+my\s+(?:memory|profile)\b))/gi;
const baWritePattern = /(?:^|[，,：:\s])(?:请|麻烦|帮我|请你|你|现在)?((?:把|将)[^，,。！？；;\n]{1,40}?(?:记住|记下|保存|存入)|(?:把|将)[^，,。！？；;\n]{0,24}?(?:记忆|记录|关于你|个人资料|背景|称呼|昵称|名字|姓名|身份|职业|角色|偏好|习惯|项目|代号|profile|memory|nickname|role|project)[^，,。！？；;\n]{0,20}?(?:改[成为]|更新[成为]|替换[成为]))/gi;
const correctionTriggerPattern = /(?:^|[，,：:\s])((?:请|麻烦|帮我|请你|现在|以后|今后|从现在起)?(?:改叫我|改喊我|改称呼我|更正一下|纠正一下|不对[，,]\s*(?:我|以后)?(?:叫|负责|是)|错了[，,]\s*(?:我|以后)?(?:叫|负责|是)|call\s+me\s+.{1,20}\s+instead|change\s+my\s+(?:name|nickname|role|project)\s+to))/gi;
const updateIntentPattern = /(?:更新|修改|更正|纠正|改[成为叫喊称呼]|换[成为]|替换|不再|错了|不对|update\b|change\b|correct\b|replace\b|instead\b)/i;
const quotedCommandPattern = /(?:记住|记下|保存(?:到|为)?(?:长期)?(?:记忆|关于你)|存入(?:长期)?记忆|\bremember\b|\bsave\s+(?:to|in)\s+memory\b)/i;

const removal = /^(?:请|帮我|麻烦|请你|你|把|现在|please )*(?:忘记|忘掉|删除|移除|清除|forget\b|delete my memory\b)\s*(.+)$/i;

interface ParsedSentence {
  text: string;
  start: number;
  end: number;
  quotes: QuotedRange[];
  masked: string;
}

function splitQuoteAwareSentences(block: string): { sentences: ParsedSentence[]; blockQuotes: QuotedRange[] } {
  const blockQuotes = findQuotedRanges(block);
  const sentences: ParsedSentence[] = [];
  const inAnyQuote = (pos: number) => blockQuotes.some((q) => pos >= q.start && pos < q.end);
  let segStart = 0;
  for (let i = 0; i <= block.length; i++) {
    const isBreak = i === block.length || (!inAnyQuote(i) && /[\n。！？；;]/.test(block[i]!));
    if (!isBreak) continue;
    const raw = block.slice(segStart, i);
    const lead = raw.length - raw.trimStart().length;
    const text = raw.trim();
    if (text) {
      const start = segStart + lead;
      const end = start + text.length;
      const quotes = blockQuotes
        .filter((q) => q.start >= start && q.end <= end)
        .map((q) => ({ start: q.start - start, end: q.end - start, inner: q.inner }));
      sentences.push({ text, start, end, quotes, masked: maskRanges(text, quotes) });
    }
    segStart = i + 1;
  }
  return { sentences, blockQuotes };
}

/**
 * 仅按客观结构区分“被引用的语句/命令材料”与“用户陈述中用引号标出的短名称或代号”：
 * - 整句只有引文（引号外无陈述）、引文含句末标点/换行、或引文内含记忆命令时视为引文材料；
 * - 不依赖职业或“翻译”等外层词表，避免误伤“我是翻译，请记住，以后叫我‘小雨’。”
 */
function isQuotedPassageOrCommand(sent: ParsedSentence, q: QuotedRange): boolean {
  if (!sent.masked.trim()) return true;
  if (/[。！？；;\n]|[.!?](?:\s|$)/.test(q.inner)) return true;
  if (quotedCommandPattern.test(q.inner)) return true;
  return false;
}

/**
 * 在单个引文感知句子的掩码串上查找位于引号之外的明确写入/更正区间 [triggerStart, sentenceEnd]。
 * 仅向右支配至句末（支持“请记住以下两件事：我叫小雨，我是设计师。”一次保存多项），不逆向授权触发器前的无关陈述。
 */
function explicitSpansInSentence(sent: ParsedSentence, includeCorrection: boolean): [number, number][] {
  if (!sent.masked.trim()) return [];
  const spans: [number, number][] = [];
  const scan = (pattern: RegExp) => {
    pattern.lastIndex = 0;
    for (const m of sent.masked.matchAll(pattern)) {
      const full = m[0]!;
      const body = m[1]!;
      const offset = m.index! + full.indexOf(body);
      spans.push([offset, sent.text.length]);
    }
  };
  scan(writeTriggerPattern);
  scan(baWritePattern);
  if (includeCorrection) scan(correctionTriggerPattern);
  return spans;
}

/**
 * 计算整块中每个句子的明确授权区间；若前一句以明确写入指令加冒号结尾（如“请记住以下两件事：\n1. …\n2. …”），后续非引文列表行共享授权。
 */
function sentenceExplicitSpans(sentences: readonly ParsedSentence[], includeCorrection: boolean): [number, number][][] {
  const result: [number, number][][] = [];
  let colonListAuthorized = false;
  for (const s of sentences) {
    const own = explicitSpansInSentence(s, includeCorrection);
    if (own.length) {
      result.push(own);
      colonListAuthorized = /[：:]\s*$/.test(s.masked);
    } else if (colonListAuthorized && s.masked.trim()) {
      result.push([[0, s.text.length]]);
    } else {
      result.push([]);
      colonListAuthorized = false;
    }
  }
  return result;
}

function hasExplicitWrite(question: string): boolean {
  if (noRetention(question)) return false;
  for (const block of outsideCodeBlocks(question)) {
    const { sentences } = splitQuoteAwareSentences(block);
    if (sentences.some((s) => explicitSpansInSentence(s, true).length > 0)) return true;
  }
  return false;
}

interface QuoteContext {
  sentence: string;
  authorizedSpan: string | null;
  inQuotedPassage: boolean;
}

/**
 * 核实 quote 逐字连续存在于本轮用户非代码块原话中，并基于同一套引文感知切句计算是否位于引文材料或明确授权作用域内。
 */
function locateQuoteContext(question: string, quote: string, includeCorrection: boolean): QuoteContext {
  let fallback: QuoteContext | undefined;
  for (const part of outsideCodeBlocks(question)) {
    const { sentences, blockQuotes } = splitQuoteAwareSentences(part);
    const spansBySentence = sentenceExplicitSpans(sentences, includeCorrection);
    let idx = part.indexOf(quote);
    while (idx >= 0) {
      const endIdx = idx + quote.length;
      const singleIndex = sentences.findIndex((s) => idx >= s.start && endIdx <= s.end);
      let ctx: QuoteContext;
      if (singleIndex >= 0) {
        const single = sentences[singleIndex]!;
        const qStart = idx - single.start;
        const qEnd = endIdx - single.start;
        const inQuotedPassage = single.quotes.some((q) =>
          qStart < q.end && qEnd > q.start && isQuotedPassageOrCommand(single, q));
        const hit = !inQuotedPassage
          ? spansBySentence[singleIndex]!.find(([start, end]) => qStart >= start && qEnd <= end)
          : undefined;
        ctx = {
          sentence: single.text,
          authorizedSpan: hit ? single.text.slice(hit[0], hit[1]).trim() : null,
          inQuotedPassage,
        };
      } else {
        const crossedIndices = sentences
          .map((s, i) => ({ s, i }))
          .filter(({ s }) => s.end > idx && s.start < endIdx);
        const firstStart = crossedIndices[0]?.s.start ?? idx;
        const lastEnd = crossedIndices.at(-1)?.s.end ?? endIdx;
        const sentence = part.slice(firstStart, lastEnd).trim();
        const inQuotedPassage = blockQuotes.some((q) => {
          if (!(idx < q.end && endIdx > q.start)) return false;
          const owner = sentences.find((s) => q.start >= s.start && q.end <= s.end);
          if (!owner) return true;
          return isQuotedPassageOrCommand(owner, { start: q.start - owner.start, end: q.end - owner.start, inner: q.inner });
        });
        const allAuthorized = !inQuotedPassage && crossedIndices.length > 0 && crossedIndices.every(({ s, i }) =>
          spansBySentence[i]!.some(([start, end]) => start === 0 && end >= s.text.length));
        ctx = {
          sentence,
          authorizedSpan: allAuthorized ? sentence : null,
          inQuotedPassage,
        };
      }
      if (!ctx.inQuotedPassage) return ctx;
      if (!fallback) fallback = ctx;
      idx = part.indexOf(quote, idx + 1);
    }
  }
  if (fallback) return fallback;
  throw new ToolError('未写入，原话依据与本轮用户原文不符。请在 quote 中逐字复制连续原文，勿改写。');
}

/**
 * 校验可客观验证的原话依据真实性与数据约束：
 * 1. quote 必须逐字连续存在于本轮用户非代码块原话中，且不落入被引用的语句/命令材料；
 * 2. 禁止敏感信息与控制字符；
 * 3. 若进行了概括（summary !== quote），禁止引入原话未出现的数字或 ASCII 标识，且核心内容须直接源自 quote。
 */
function verifyEvidence(question: string, summary: string, quote: string, includeCorrection: boolean): QuoteContext {
  const ctx = locateQuoteContext(question, quote, includeCorrection);
  if (ctx.inQuotedPassage) {
    throw new ToolError('未写入，引文或材料内部的语句不能作为写入依据');
  }
  if (quote.length < 2 || summary.length < 2 || unsafe.test(question) || unsafe.test(quote) || unsafe.test(summary) ||
      /[\r\n\0]/.test(quote) || /[\r\n\0]/.test(summary)) {
    throw new ToolError('未写入，只允许本次用户提供的非敏感事实');
  }

  if (summary === quote) return ctx;

  const lowerQuote = quote.toLowerCase();
  for (const token of summary.match(/\d+|[a-zA-Z][a-zA-Z0-9_-]*/g) ?? []) {
    if (token.length >= 2 && !lowerQuote.includes(token.toLowerCase())) {
      throw new ToolError('未写入，概括包含原话依据中未出现的数字或英文标识，请仅概括用户原话中的明确事实。');
    }
    if (/^\d+$/.test(token) && !lowerQuote.includes(token)) {
      throw new ToolError('未写入，概括包含原话依据中未出现的数字，请核对原话依据。');
    }
  }

  const stripped = summary
    .replace(/^(?:首选称呼|称呼|姓名|名字|个人背景|背景|身份|职业|角色|长期偏好|偏好|项目资料|项目|关于你|其他|事实)\s*[：:]\s*/g, '')
    .replace(/(?:用户|本人|希望被称呼为|平时|习惯于?|负责|从事|使用|喜欢|偏好|经常|目前|项目|代号|关于|是|为|的|在|叫|喊|有|和|与|及|了)/g, '')
    .replace(/[\s。，,、.!?！？:：;；"'“”‘’「」『』（）()\[\]【】\-—_]+/g, '');
  if (!stripped) {
    throw new ToolError('未写入，概括缺少实质事实内容，请保留具体信息。');
  }
  const chars = [...stripped.toLowerCase()];
  const matched = chars.filter((ch) => lowerQuote.includes(ch)).length;
  const ratio = matched / chars.length;
  const hasAnchor = chars.length === 1
    ? lowerQuote.includes(chars[0]!)
    : Array.from({ length: chars.length - 1 }, (_, i) => chars[i]! + chars[i + 1]!)
        .some((bi) => lowerQuote.includes(bi));
  if (ratio < 0.75 || !hasAnchor) {
    throw new ToolError('未写入，概括内容与原话依据不一致或引入了未提及的信息，请紧扣用户原话概括。');
  }
  return ctx;
}

function canForget(question: string, note: Note, notes: Note[]) {
  // 不能仅凭模型选择的 ref 删除。需要本轮命令中的目标能唯一对应原记录。
  const target = removal.exec(question.trim())?.[1]?.split(/[，,。；;！!\n]/)[0];
  if (!target || /全部|所有|全都|一切|all\b|[?？]/i.test(question)) return false;
  const key = target.replace(/^(?:关于|我的|我那条|有关|那条|这条|the )+/i, '')
    .replace(/(?:的|相关|这条|那条|记忆|记录|背景|资料|这一条|那一条|吧|[。.!！\s])+$/g, '')
    .replace(/[「」“”"']/g, '').trim().toLowerCase();
  if (key.length < 2) return false;
  const matches = notes.filter((n) =>
    n.text.toLowerCase().includes(key) ||
    categories[n.category].toLowerCase() === key);
  return matches.length === 1 && matches[0]?.id === note.id;
}

export const pageFields = {
  offset: { type: 'integer', minimum: 0, maximum: 10_000_000, optional: true, description: '后续页使用上次返回的 nextOffset' },
  limit: { type: 'integer', minimum: 1, maximum: 10, optional: true, description: '每页条数，默认 5' },
} as const;

export const memoryIds = Object.freeze({
  search: 'memory.search', read: 'memory.read', save: 'memory.save', update: 'memory.update', forget: 'memory.forget',
});

export function memoryInvalidates(id: string) {
  return id === memoryIds.update || id === memoryIds.forget;
}

export interface MemoryChange {
  label: string;
  added?: string;
  section?: Section;
  forgotten?: boolean;
}

export interface MemoryTask {
  question: string;
  source: Reference;
  issue: (key: string) => string;
  refs: ReadonlyMap<string, string>;
  onChange?: (change: MemoryChange) => void;
  confirm?: (note: Note, signal: AbortSignal) => Promise<boolean>;
}

export function memoryTools(book: Notebook, task: MemoryTask) {
  const { question, source, issue, refs } = task;
  const privateTurn = noRetention(question);
  let approved: string | undefined;
  const read = { writes: false, network: false, independent: true };
  const write = { writes: true, network: false };
  const ref = { type: 'string', maxLength: 12 } as const;
  const textField = {
    type: 'string',
    maxLength: 400,
    description: '精简客观的事实陈述，保留否定与纠正语义',
  } as const;
  const quoteField = {
    type: 'string',
    maxLength: 600,
    optional: true,
    description: '本轮用户连续原话依据（概括时必填）',
  } as const;
  const sectionField = {
    type: 'string',
    maxLength: 10,
    optional: true,
    description: 'about（仅限 nickname/identity/preference）或 memory（按需记忆，project/other 须存此处）',
  } as const;
  const categoryField = {
    type: 'string',
    maxLength: 16,
    description: 'nickname（称呼）、identity（背景）、preference（偏好）、project（项目）、other（其他）',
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
  function remember(value: string, quoteValue: string | undefined, type: string | undefined, sectionValue: string | undefined, old?: Note) {
    const state = enabled();
    if (privateTurn) throw new ToolError('本轮用户要求不保存记忆');
    const summary = value.trim();
    const quote = (quoteValue ?? value).trim();
    const ctx = verifyEvidence(question, summary, quote, Boolean(old));

    if (old && touched.has(old.id)) throw new ToolError('该条记忆本轮已经处理');
    if (type !== undefined && !Object.hasOwn(categories, type)) throw new ToolError(categoryField.description);
    if (sectionValue !== undefined && sectionValue !== 'about' && sectionValue !== 'memory') {
      throw new ToolError('无效分区，仅支持 about 或 memory');
    }

    const targetCategory: Category = (type as Category | undefined) ?? old?.category ?? 'other';
    const targetSection: Section = old ? old.section : ((sectionValue as Section | undefined) ?? suggestedSection(targetCategory));

    if (old && old.category !== 'other' && targetCategory !== 'other' && targetCategory !== old.category) {
      throw new ToolError('未更新，不能跨类别改写已有记录，请确认目标或新建保存');
    }

    const authorizedSpan = ctx.authorizedSpan;
    const explicitForManual = Boolean(authorizedSpan) &&
      (updateIntentPattern.test(authorizedSpan!) || old?.category === 'nickname');
    const isExplicit = old?.origin === 'manual' ? explicitForManual : Boolean(authorizedSpan);

    if (!state.learn && !isExplicit) {
      throw new ToolError('自动了解已关闭，仅接受用户明确要求的保存或更正');
    }

    // 助手新建记录分区约束：项目资料与其他具体事实仅存按需 memory，不得直接写入关于你默认背景。
    if (!old && targetSection === 'about' && (targetCategory === 'project' || targetCategory === 'other')) {
      throw new ToolError('未写入，项目资料与其他具体事实属于按需记忆，不能写入「关于你」默认背景');
    }
    if (old && targetSection === 'about' && targetCategory === 'project') {
      throw new ToolError('未写入，项目资料不能归类到「关于你」默认背景');
    }

    if (targetCategory === 'nickname' && targetSection === 'about' &&
        state.notes.some((n) => n.section === 'about' && n.category === 'nickname' && n.id !== old?.id)) {
      throw new ToolError('已有首选称呼。若用户要求更正，先搜索原记录再更新。');
    }

    let note: Note | undefined;
    try {
      note = book.remember(state, {
        text: summary,
        evidence: quote,
        origin: isExplicit ? 'explicit' : 'learned',
        source,
        old,
        section: targetSection,
        category: targetCategory,
      });
    } catch (err) {
      throw new ToolError(err instanceof Error ? err.message : '未能写入记忆');
    }
    if (!note) return { data: { changed: false, message: '已有相同记忆' }, summary: '已有相同记忆，未重复写入' };
    return record(
      old
        ? (note.section === 'about' ? '已更新关于你' : '已更新记忆')
        : (note.section === 'about' ? '已保存到关于你' : '已保存记忆'),
      note,
      !old,
    );
  }

  const tools = toolset(
    defineTool({
      id: memoryIds.search, title: '搜索记忆', effects: read,
      description: '仅查关于你与按需记忆（一般回忆用 recall.search），省略 query 列出全部。更新或遗忘前先取 ref。',
      fields: {
        query: { type: 'string', maxLength: 160, optional: true },
        section: { type: 'string', maxLength: 10, optional: true, description: 'about 或 memory' },
        ...pageFields,
      },
      execute({ query = '', section, offset = 0, limit = 5 }) {
        if (section !== undefined && section !== 'about' && section !== 'memory') {
          throw new ToolError('无效分区，仅支持 about 或 memory');
        }
        // 只检索已核定的事实正文与分类，不索引原始依据快照，防止其他条目的重叠依据在删改后带回旧信息。
        const notes = enabled().notes
          .filter((n) => !section || n.section === section)
          .map((n) => ({
            ...n,
            scope: 'user',
            raw: n,
            title: categories[n.category] + ' ' + n.category + ' ' + (n.section === 'about' ? '关于你 about' : '记忆 memory'),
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
                sourceType: n.section === 'about' ? '已保存事实·关于你' : '已保存事实·记忆',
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
      description: '按本轮 ref 阅读完整记忆正文。',
      fields: { ref },
      execute(input) {
        const note = resolve(input.ref);
        // 仅外发已核定的事实正文，原话依据留作本地溯源，避免重叠依据向模型泄露已删或已改写的旧资料。
        return {
          data: {
            sourceType: note.section === 'about' ? '已保存事实·关于你' : '已保存事实·记忆',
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
      id: memoryIds.save, title: '保存记忆', effects: write,
      fields: { text: textField, quote: quoteField, category: categoryField, section: sectionField },
      description: '保存稳定背景到 about 或细节到 memory。概括时在 quote 附原话依据；不存已知、他人、假设、临时与敏感信息。',
      execute: (input) => remember(input.text, input.quote, input.category, input.section),
    }),
    defineTool({
      id: memoryIds.update, title: '更新记忆', effects: write,
      fields: { ref, text: textField, quote: quoteField, category: { ...categoryField, optional: true } },
      description: '用新事实更新已检索记录，保留原分区。manual 手改条仅用户明确更正时可改。',
      execute: (input) => remember(input.text, input.quote, input.category, undefined, resolve(input.ref)),
    }),
    defineTool({
      id: memoryIds.forget, title: '遗忘记忆', effects: write, fields: { ref },
      description: '仅在用户明确要求遗忘唯一目标时按 ref 删除，禁止批量删除。',
      execute(input) {
        const note = deletion(input.ref);
        if (approved !== note.id) throw new ToolError('未确认删除');
        approved = undefined;
        book.change(revision, { type: 'delete', id: note.id });
        const label = note.section === 'about' ? '已从关于你移除' : '已删除记忆';
        const receipt = record(label, note, false, true);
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

  // 工具可见性、执行权限与运行时指令共用同一写入边界，确保不出现开放写工具却提示无写入权限的矛盾。
  const canWrite = () => book.read().learn || hasExplicitWrite(question);
  function deletion(key: string) {
    const note = resolve(key);
    if (touched.has(note.id) || !canForget(question, note, enabled().notes)) {
      throw new ToolError('未删除，请明确指定唯一的一条记忆');
    }
    return note;
  }
  async function approveDeletion(key: string, signal: AbortSignal) {
    approved = undefined;
    const note = deletion(key);
    if (!await task.confirm?.(note, signal) || signal.aborted || deletion(key).id !== note.id) return false;
    approved = note.id;
    return true;
  }
  function available(id: string, writable: boolean) {
    if (!book.read().enabled) return false;
    if (id === memoryIds.search || id === memoryIds.read) return true;
    if (!writable || privateTurn) return false;
    return id === memoryIds.forget || ((id === memoryIds.save || id === memoryIds.update) && canWrite());
  }
  return { tools, current, modified, available, approveDeletion };
}
