import { rankRecords } from './recall.js';
import { defineTool, ToolError, toolset } from '@haharness/ability';
import type { Notebook } from './notebook.js';
import { categories, suggestedSection, type Category, type Note, type Reference, type Section } from './personal.js';

export const unsafe = /密码|口令|验证码|身份证|银行卡|病历|疾病|宗教|政治倾向|住址|电话|手机号|密钥|secret|api[ _-]?key|password|token\s*[:=]|sk-[\w-]{10}|\d{10,}|\S+@\S+\.\S+/i;

// 仅在执行边界检查不可由模型自行授予的权限。普通对话没有意图分类前置请求。
export function noRetention(text: string) {
  return /(?:不要|不用|别|禁止|切勿|不许)(?:再|把这(?:条|句|段|个)话?)?(?:保存|记住|记录|记下|记入|存储|记到)|(?:这(?:条|句|段|个|次)?|本轮|该条)?(?:不要|不用|别|不用再|别再)记(?:住|录|下|入|下来|着|进记忆)?(?=$|[，,。；;！!？?\s])|do not (?:remember|save)|don't (?:remember|save)/i.test(text);
}

const explicitWriteHead = /^(?:请|麻烦|帮我|请你|请帮我|请将|请把|请为我|你|现在|顺便|还有|另外|please )*(?:记住|记下|保存(?:到|为)?(?:长期)?(?:记忆|关于你)|存入(?:长期)?记忆|更新(?:我的)?(?:记忆|关于你|个人资料|背景|称呼|身份)|修改(?:我的)?(?:记忆|关于你|个人资料|背景|称呼|身份)|更正(?:我的)?(?:记忆|关于你|个人资料|背景|称呼|身份)|remember\b|save (?:to|in) memory\b|update my (?:memory|profile)\b)/i;
const explicitCorrectionPattern = /(?:请|麻烦|帮我|请你|现在|以后|今后|从现在起)?(?:改叫我|改喊我|改称呼我|把我的(?:称呼|名字|身份|背景|偏好|项目资料|记忆)改[成为]|将我的(?:称呼|名字|身份|背景)改[成为]|更正一下|纠正一下|不对[，,]\s*(?:我|以后)?(?:叫|负责|是)|错了[，,]\s*(?:我|以后)?(?:叫|负责|是)|call me .{1,20} instead|change my (?:name|nickname|role) to)/i;
const removal = /^(?:请|帮我|麻烦|请你|你|把|现在|please )*(?:忘记|忘掉|删除|移除|清除|forget\b|delete my memory\b)\s*(.+)$/i;

const hypotheticalPrefix = /^(?:假如|假设|如果|要是|设想|倘若|假装|打个比方|举个例子|比方说|比如我说|suppose\b|assuming\b|if i were\b|what if\b|imagine i\b)/i;
const hypotheticalPhrase = /(?:假如|假设|如果|要是|假装)(?:我说|我是|我叫|我负责|我喜欢)|(?:这句话|这句|这段话)有几个字/;
const temporaryPattern = /(?:(?:仅|只)?(?:在)?(?:这次|这一次|本次|本轮|这一轮|今天这次|临时|暂时|这场|角色扮演中?)(?:请|麻烦|帮我|就)?(?:先|都)?(?:叫我|喊我|称呼我|当我是|把我当|用这个称呼)|(?:只在|仅限|仅在)(?:这次|本轮|本次|角色扮演)|临时(?:叫我|喊我|称呼我))/i;
const thirdPartySubject = /^(?:我(?:的)?)?(?:爸|爸爸|父亲|妈|妈妈|母亲|父母|哥|哥哥|姐|姐姐|弟|弟弟|妹|妹妹|爷爷|奶奶|外公|外婆|朋友|好友|闺蜜|哥们|同事|同学|室友|邻居|老师|老板|领导|上司|妻子|老婆|丈夫|老公|对象|女友|男友|伴侣|爱人|孩子|儿子|女儿|小孩|他|她)(?:[们]?)/;
const addressesUser = /(?:叫我|喊我|称呼我|管我叫)/;
const negationWords = /(?:不|没|没有|非|无|讨厌|拒绝|反感|避免|少|勿|别|并非|不再|never\b|not\b|don't\b|do not\b|dislike\b|hate\b)/i;
const politeNegation = /(?:不用客气|不要紧|没关系|不必客气|不要客气)/;

function outsideCodeBlocks(text: string): string[] {
  return text.split(/`{3}/).filter((_, i) => i % 2 === 0);
}

function clausesOf(question: string): string[] {
  return outsideCodeBlocks(question)
    .flatMap((part) => part.split(/[。！？；;\n]+/))
    .map((s) => s.trim())
    .filter(Boolean);
}

function stripQuotedText(text: string): string {
  return text.replace(/[“"「『][^”"」』]*[”"」』]/g, '');
}

function isClauseExplicitWrite(clause: string): boolean {
  const plain = stripQuotedText(clause).trim();
  if (!plain || hypotheticalPrefix.test(plain) || hypotheticalPhrase.test(clause)) return false;
  if (explicitWriteHead.test(plain)) return true;
  // 也支持“逗号后”的明确写入指令，例如“另外，请记住项目代号是云帆”
  return plain.split(/[，,]+/).some((seg) => explicitWriteHead.test(seg.trim()));
}

function isClauseExplicitCorrection(clause: string): boolean {
  const plain = stripQuotedText(clause).trim();
  if (!plain || hypotheticalPrefix.test(plain) || hypotheticalPhrase.test(clause)) return false;
  return isClauseExplicitWrite(clause) || explicitCorrectionPattern.test(plain);
}

function hasExplicitWrite(question: string): boolean {
  if (noRetention(question)) return false;
  const clauses = clausesOf(question);
  return clauses.some((c) => isClauseExplicitWrite(c) || isClauseExplicitCorrection(c));
}

function findQuoteClause(question: string, quote: string): string {
  const clauses = clausesOf(question);
  const direct = clauses.find((c) => c.includes(quote));
  if (direct) return direct;
  // 若 quote 跨越了句号，收集与 quote 重叠的完整子句片段
  const parts = outsideCodeBlocks(question);
  const host = parts.find((p) => p.includes(quote)) ?? quote;
  const idx = host.indexOf(quote);
  const before = host.slice(0, idx);
  const after = host.slice(idx + quote.length);
  const start = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('。'), before.lastIndexOf('！'), before.lastIndexOf('？'), before.lastIndexOf('；'));
  const endRel = after.search(/[\n。！？；]/);
  return host.slice(start + 1, endRel < 0 ? host.length : idx + quote.length + endRel).trim();
}

function quoteInsideQuotes(question: string, quote: string): boolean {
  for (const part of outsideCodeBlocks(question)) {
    for (const match of part.matchAll(/[“"「『]([^”"」』]+)[”"」』]/g)) {
      if (match[1]?.includes(quote)) return true;
    }
  }
  return false;
}

function checkThirdParty(clause: string, quote: string): string | null {
  for (const seg of [quote.trim(), clause.trim(), ...clause.split(/[，,]+/).map((s) => s.trim())]) {
    if (!seg) continue;
    if (!seg.includes(quote) && !quote.includes(seg)) continue;
    const m = thirdPartySubject.exec(seg);
    if (m && !addressesUser.test(seg)) return m[0]!;
  }
  return null;
}

/**
 * 校验精简概括与本轮用户原话依据的一致性，防止幻觉或篡改实体：
 * 1. quote 必须逐字连续存在于本轮用户非代码块原话中；
 * 2. 若进行了概括（summary !== quote），数字与 ASCII 词元不可凭空出现，否定语义不可反转，核心字符须主要源自 quote。
 */
function verifyEvidence(question: string, summary: string, quote: string) {
  const fromUser = outsideCodeBlocks(question).some((part) => part.includes(quote));
  if (!fromUser) {
    throw new ToolError('未写入，原话依据与本轮用户原文不符。请在 quote 中逐字复制连续原文，勿改写。');
  }
  if (quote.length < 2 || summary.length < 2 || unsafe.test(question) || unsafe.test(quote) || unsafe.test(summary) ||
      /[\r\n\0]/.test(quote) || /[\r\n\0]/.test(summary)) {
    throw new ToolError('未写入，只允许本次用户提供的非敏感事实');
  }
  if (summary === quote) return;

  const lowerQuote = quote.toLowerCase();
  // 1. 禁止引入 quote 中不存在的数字或 ASCII 词元/代号
  for (const token of summary.match(/\d+|[a-zA-Z][a-zA-Z0-9_-]*/g) ?? []) {
    if (token.length >= 2 && !lowerQuote.includes(token.toLowerCase())) {
      throw new ToolError('未写入，概括包含原话依据中未出现的数字或英文标识，请仅概括用户原话中的明确事实。');
    }
    if (/^\d+$/.test(token) && !lowerQuote.includes(token)) {
      throw new ToolError('未写入，概括包含原话依据中未出现的数字，请核对原话依据。');
    }
  }

  // 2. 防止否定语义被概括反转为肯定
  const quoteNeg = negationWords.test(quote) && !politeNegation.test(quote);
  if (quoteNeg && !negationWords.test(summary)) {
    throw new ToolError('未写入，概括遗漏了原话中的否定或限制语义，请保留完整含义。');
  }

  // 3. 剥离常见结构化标签前缀与虚词后，校验核心内容直接来源于 quote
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
    (n.evidence?.toLowerCase().includes(key) ?? false) ||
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
    description: 'about（关于你，默认提供）或 memory（按需记忆），默认按类型归属',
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
    verifyEvidence(question, summary, quote);

    if (old && touched.has(old.id)) throw new ToolError('该条记忆本轮已经处理');
    if (type !== undefined && !Object.hasOwn(categories, type)) throw new ToolError(categoryField.description);
    if (sectionValue !== undefined && sectionValue !== 'about' && sectionValue !== 'memory') {
      throw new ToolError('无效分区，仅支持 about 或 memory');
    }

    const clause = findQuoteClause(question, quote);
    // 拦截假设、举例与引号内测试句
    if (hypotheticalPrefix.test(clause) || hypotheticalPhrase.test(clause) ||
        (hypotheticalPhrase.test(question) && quoteInsideQuotes(question, quote))) {
      throw new ToolError('未写入，假设、举例或引文内容不能保存为长期背景或记忆');
    }
    // 拦截临时或角色扮演要求
    if (temporaryPattern.test(clause) || temporaryPattern.test(quote)) {
      throw new ToolError('未写入，临时或单次对话要求不能保存为长期背景或记忆');
    }

    const clauseExplicitWrite = isClauseExplicitWrite(clause);
    const clauseExplicitCorrection = isClauseExplicitCorrection(clause);
    const isExplicit = old ? (clauseExplicitWrite || clauseExplicitCorrection) : clauseExplicitWrite;
    if (!state.learn && !isExplicit) {
      throw new ToolError('自动了解已关闭，仅接受用户明确要求的保存或更正');
    }

    const targetCategory: Category = (type as Category | undefined) ?? old?.category ?? 'other';
    const targetSection: Section = old ? old.section : ((sectionValue as Section | undefined) ?? suggestedSection(targetCategory));

    // 他人陈述防护：绝不把家人/朋友/同事等他人情况写成用户「关于你」背景，也不自动学习；仅明确要求且保留他人主语时可存为按需记忆。
    const thirdParty = checkThirdParty(clause, quote);
    if (thirdParty) {
      if (targetSection === 'about') {
        throw new ToolError('未写入，他人情况不能保存为用户的「关于你」长期背景');
      }
      if (!isExplicit) {
        throw new ToolError('未写入，他人情况不会自动保存，仅在用户明确要求记录时保存为按需记忆');
      }
      if (!summary.includes(thirdParty) && !thirdPartySubject.test(summary)) {
        throw new ToolError('未写入，记录他人事实时必须保留明确主语，不能归属给用户本人');
      }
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
        const notes = enabled().notes
          .filter((n) => !section || n.section === section)
          .map((n) => ({
            ...n,
            scope: 'user',
            text: n.evidence && n.evidence !== n.text ? n.text + '\n' + n.evidence : n.text,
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
      description: '按本轮 ref 阅读完整记忆与依据。',
      fields: { ref },
      execute(input) {
        const note = resolve(input.ref);
        return {
          data: {
            sourceType: note.section === 'about' ? '已保存事实·关于你' : '已保存事实·记忆',
            section: note.section,
            category: note.category,
            origin: note.origin,
            text: note.text,
            ...(note.evidence && note.evidence !== note.text && { evidence: note.evidence }),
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

  // 复用执行时的授权边界，避免向模型提供本轮不可能执行的写操作。
  const canSave = () => book.read().learn || hasExplicitWrite(question);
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
    return id === memoryIds.forget || ((id === memoryIds.save || id === memoryIds.update) && canSave());
  }
  return { tools, current, modified, available, approveDeletion };
}
