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
  innerStart: number;
  innerEnd: number;
  inner: string;
}

const directionalQuoteClosers: Record<string, string> = { '“': '”', '「': '」', '『': '』', '‘': '’' };

/**
 * 在完整非代码块原文中解析配对引文区间（保留跨句、跨行与嵌套引文的完整边界，避免先切句导致后半句丢失左引号）。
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
        ranges.push({
          start: top.start,
          end: i + 1,
          innerStart: top.start + 1,
          innerEnd: i,
          inner: text.slice(top.start + 1, i),
        });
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
  // 容错未闭合的中文方向引号（如漏写右引号的翻译引文），不吞并单次 ASCII 双引号
  if (stack.length && stack[0]!.closer !== '"') {
    const start = stack[0]!.start;
    ranges.push({
      start,
      end: text.length,
      innerStart: start + 1,
      innerEnd: text.length,
      inner: text.slice(start + 1),
    });
  }
  return ranges;
}

function maskRanges(text: string, ranges: readonly { start: number; end: number }[]): string {
  if (!ranges.length) return text;
  // 按 UTF-16 索引构造等长掩码串，保证正则匹配偏移与原文严格一致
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

// 按子句识别拒绝记忆结构，先在完整原文上屏蔽引文区间再切分，覆盖“别把这件事记住”“这条别存”而不误伤引文或“不要忘记蓝色”。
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

// 明确写入/更正触发器（定向分句作用域：仅授权触发器所在分句或紧随“请记住，”后的单个分句，严禁跨越无关逗号分句）。
const writeTriggerPattern = /(?:^|[，,：:\s])((?:请|麻烦|帮我|请你|请帮我|请将|请把|请为我|你|现在|顺便|还有|另外|please\s+)?(?:记住|记下|保存(?:到|为)?(?:长期)?(?:记忆|关于你)|存入(?:长期)?记忆|更新(?:我的)?(?:记忆|关于你|个人资料|背景|称呼|身份|偏好|项目)|修改(?:我的)?(?:记忆|关于你|个人资料|背景|称呼|身份|偏好|项目)|更正(?:我的)?(?:记忆|关于你|个人资料|背景|称呼|身份|偏好|项目)|remember\b|save\s+(?:to|in)\s+memory\b|update\s+my\s+(?:memory|profile)\b))/gi;
const baWritePattern = /(?:^|[，,：:\s])(?:请|麻烦|帮我|请你|你|现在)?((?:把|将)[^，,。！？；;\n]{1,40}?(?:记住|记下|保存|存入)|(?:把|将)[^，,。！？；;\n]{0,24}?(?:记忆|记录|关于你|个人资料|背景|称呼|昵称|名字|姓名|身份|职业|角色|偏好|习惯|项目|代号|profile|memory|nickname|role|project)[^，,。！？；;\n]{0,20}?(?:改[成为]|更新[成为]|替换[成为]))/gi;
const correctionTriggerPattern = /(?:^|[，,：:\s])((?:请|麻烦|帮我|请你|现在|以后|今后|从现在起)?(?:改叫我|改喊我|改称呼我|更正一下|纠正一下|不对[，,]\s*(?:我|以后)?(?:叫|负责|是)|错了[，,]\s*(?:我|以后)?(?:叫|负责|是)|call\s+me\s+.{1,20}\s+instead|change\s+my\s+(?:name|nickname|role)\s+to))/gi;
const leadingDirectiveStrip = /^(?:(?:请|麻烦|帮我|请你|请帮我|请将|请把|请为我|你|现在|顺便|还有|另外)\s*)*(?:记住|记下|保存(?:到|为)?(?:长期)?(?:记忆|关于你)|存入(?:长期)?记忆|更新(?:我的)?(?:记忆|关于你|个人资料|背景|称呼|身份|偏好|项目)|修改(?:我的)?(?:记忆|关于你|个人资料|背景|称呼|身份|偏好|项目)|更正(?:我的)?(?:记忆|关于你|个人资料|背景|称呼|身份|偏好|项目)|更正一下|纠正一下|remember\b|save\s+(?:to|in)\s+memory\b|update\s+my\s+(?:memory|profile)\b)[，,：:\s]*/i;

const updateIntentPattern = /(?:更新|修改|更正|纠正|改[成为叫喊称呼]|换[成为]|替换|不再|错了|不对|update\b|change\b|correct\b|replace\b|instead\b)/i;
const genericMemoryTarget = /(?:记忆|记录|关于你|个人资料|背景|资料|memory\b|profile\b)/i;
const domainClues: Record<Exclude<Category, 'other'>, RegExp> = {
  nickname: /(?:称呼|昵称|叫我|喊我|名字|姓名|nickname\b|call\s+me\b)/i,
  identity: /(?:身份|职业|角色|岗位|工作|背景|简介|关于我|identity\b|profile\b|role\b)/i,
  preference: /(?:偏好|喜好|爱好|习惯|口味|风格|喜欢|不喜欢|讨厌|preference\b|prefer\b)/i,
  project: /(?:项目|代号|工程|课题|仓库|project\b|codename\b)/i,
};

const removal = /^(?:请|帮我|麻烦|请你|你|把|现在|please )*(?:忘记|忘掉|删除|移除|清除|forget\b|delete my memory\b)\s*(.+)$/i;

const hypotheticalPrefix = /^(?:假如|假设|如果|要是|设想|倘若|假装|打个比方|举个例子|比方说|比如我说|suppose\b|assuming\b|if i were\b|what if\b|imagine i\b)/i;
const hypotheticalPhrase = /(?:假如|假设|如果|要是|假装)(?:我说|我是|我叫|我负责|我喜欢)|(?:这句话|这句|这段话)有几个字/;
const temporaryPattern = /(?:(?:仅|只)?(?:在)?(?:这次|这一次|本次|本轮|这一轮|今天这次|临时|暂时|这场|角色扮演中?)(?:请|麻烦|帮我|就)?(?:先|都)?(?:叫我|喊我|称呼我|当我是|把我当|用这个称呼)|(?:只在|仅限|仅在)(?:这次|本轮|本次|角色扮演)|临时(?:叫我|喊我|称呼我))/i;
const thirdPartyToken = '(?:我(?:的)?)?(?:爸|爸爸|父亲|妈|妈妈|母亲|父母|哥|哥哥|姐|姐姐|弟|弟弟|妹|妹妹|爷爷|奶奶|外公|外婆|朋友|好友|闺蜜|哥们|同事|同学|室友|邻居|老师|老板|领导|上司|妻子|老婆|丈夫|老公|对象|女友|男友|伴侣|爱人|孩子|儿子|女儿|小孩|家人|亲戚|他|她)(?:[们]?)';
const thirdPartySubject = new RegExp('^' + thirdPartyToken);
const thirdPartyBeforeQuote = new RegExp(`(${thirdPartyToken})(?:平时|经常|很|非常|特别|也|都|挺|最|一直|比较)?$`);
const jointUserSubject = /我(?:和|跟|与)/;
const addressesUser = /(?:叫我|喊我|称呼我|管我叫)/;
const nonNegatingIdioms = /(?:非常|特别|别人|别的|别克|别墅|区别|分别|告别|非洲|是非|不同|不错|不仅|不但|不过|不止|不得不|无所谓|不要紧|没关系|不用客气|不必客气|不要客气|沉没|淹没|沉浸|沉默)/g;
const negationWords = /(?:不|(?<![沉淹隐埋吞出覆])没|没有|并非|不是|不再|讨厌|拒绝|反感|避免|勿|(?<![特区分告性类级识鉴派个])别(?![人克墅的])|never\b|not\b|don't\b|doesn't\b|do not\b|dislike\b|hate\b|no\s+)/i;

const quotedUtterancePattern = /(?:^|[\s，,。！？；;])(?:我(?:叫|是|负责|喜欢|讨厌|习惯|住在|来自|平时|觉得|想|要)|叫我|喊我|称呼我|请记住|记住|你好|大家好|i\s+am\b|i'm\b|my\s+name\b|call\s+me\b|remember\b)/i;
const quotedMaterialFrame = /(?:翻译|译成|译为|润色|改写|重写|校对|纠错|缩写|扩写|总结|概括|分析|点评|评价|朗读|有几个字|几个字|台词|引文|原文|例句|示例|样句|文案|剧本|小说|段落|他说|她说|有人说|别人说|主角说|角色说|写道|写着|translate\b|translation\b|proofread\b|rewrite\b|paraphrase\b|summarize\b|dialogue\b|script\b|quote\b|he\s+said\b|she\s+said\b)/i;

const genericTermsForTokens = /(?:关于你|关于我|个人资料|个人背景|长期偏好|项目资料|首选称呼|手改身份|用户最新手改|旧手填背景|项目|代号|工程|课题|仓库|称呼|昵称|名字|姓名|身份|职业|角色|岗位|工作|背景|简介|偏好|喜好|爱好|习惯|口味|风格|记忆|记录|资料|关于|手改|首选|用户|最新|原来|原本|原先|以前|之前|当前|现有|目前|现在|以后|今后|平时|经常|一直|我是|我的|负责|喜欢|讨厌|叫我|喊我|改叫我|改喊我|改称呼我|改为|改成|换成|换为|替换成|替换为|更新为|更新成|修改为|修改成|更正为|更正成|变为|成为|更新|修改|更正|纠正|记住|记下|保存|存入|请帮我|麻烦|帮我|请你|请把|请将|以及|并且|或者|还有|另外|顺便|一下|这条|那条|这个|那个|\b(?:project|codename|nickname|identity|profile|role|preference|memory|record|update|change|correct|replace|instead|please|remember|save|my|the|to|into|as|is|are|for|of)\b)/gi;
const replaceConnector = /(?:改成|改为|换成|换为|替换成|替换为|更新成|更新为|修改成|修改为|更正成|更正为|变成|变为|\bto\b|\binto\b)/i;
const negationCorrectionConnector = /(?:不是|并非|不再是)/;
const leadingTargetWrapper = /^(?:(?:请帮我|麻烦|帮我|请你|请把|请将|请|你|现在|顺便|把|将|更新|修改|更正|纠正|一下|记忆|记录|关于|我那条|我的|那条|这条|这个|那个|原来的|原本的|原先的|以前的|之前的|当前的|现有的|旧的|原|\b(?:please|update|change|correct|replace|my|the)\b)\s*[，,：:\s]*)+/i;
const containerNounGlobal = /(?:项目|工程|课题|系统|产品|应用|仓库|团队|公司|\bproject\b|\brepo\b|\bteam\b|\bsystem\b)/gi;
const containerSplitZh = /^(.*?)(?:项目|工程|课题|系统|产品|应用|仓库|团队|公司)(.*)$/;
const containerSplitEn = /^(.*?)\b(?:project|repo|team|system)\b(.*)$/i;
const kvFactPattern = /^([^：:=是]+?)(?:[：:=]|\s*(?:是|改为|改成|\bis\b|\bare\b)\s*)(.+)$/i;
const categorySelfSlots: Record<Exclude<Category, 'other'>, RegExp> = {
  nickname: /^(?:首选)?(?:称呼|昵称|名字|姓名|nickname|name)$/i,
  identity: /^(?:手改|个人|用户最新|工作)?(?:身份|职业|角色|岗位|工作|背景|简介|identity|profile|role)$/i,
  preference: /^(?:长期)?(?:偏好|喜好|爱好|习惯|口味|风格|preference)$/i,
  project: /^(?:项目|工程|课题|project)$/i,
};
const categorySelfSlotSuffix = /^(.+?)(偏好|喜好|爱好|习惯|口味|风格|身份|职业|角色|称呼|昵称)$/;
const categorySelfSlotPrefix = /^(称呼|昵称|名字|姓名|身份|职业|偏好)(.+)$/;
const imperativeUpdateStart = /^(?:(?:请帮我|麻烦|帮我|请你|请|please)\s*)*(?:把|将|更新|修改|更正|纠正|update\b|change\b)/i;

interface ParsedSentence {
  text: string;
  start: number;
  end: number;
  quotes: QuotedRange[];
  masked: string;
}

/**
 * 仅在引文区间之外按句末标点与换行切分完整句子，保持跨句引文为一个整体。
 */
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
        .map((q) => ({
          start: q.start - start,
          end: q.end - start,
          innerStart: q.innerStart - start,
          innerEnd: q.innerEnd - start,
          inner: q.inner,
        }));
      sentences.push({ text, start, end, quotes, masked: maskRanges(text, quotes) });
    }
    segStart = i + 1;
  }
  return { sentences, blockQuotes };
}

/**
 * 区分“被引用的语句/翻译/台词材料”与“用户自己陈述中用引号标出的短名称或代号”（如“请记住，以后叫我‘小竹’”）。
 */
function isQuotedUtteranceOrMaterial(sent: ParsedSentence, q: QuotedRange): boolean {
  const outer = sent.masked.trim();
  // 1. 整句只有引文、没有用户在引号外的陈述框架
  if (!outer) return true;
  // 2. 引文内部包含句末标点或换行（完整句子/多句引文）
  if (/[。！？；;\n]|[.!?](?:\s|$)/.test(q.inner)) return true;
  // 3. 引文内部包含第一人称陈述、称呼或记忆指令（如“叫我小竹”“我叫小雨”“请记住”）
  if (quotedUtterancePattern.test(q.inner)) return true;
  // 4. 引号外存在翻译、润色、台词、转述、字数统计等元语言/文本处理语境
  if (quotedMaterialFrame.test(outer)) return true;
  return false;
}

function hasNegation(text: string): boolean {
  const cleaned = text.replace(nonNegatingIdioms, '');
  return negationWords.test(cleaned);
}

interface QuoteContext {
  sentence: string;
  parsedSentence?: ParsedSentence;
  crossedSentences?: ParsedSentence[];
  segment: string;
  cleanSegment: string;
  quoteStartInSentence: number;
  quoteEndInSentence: number;
  crossesSentence: boolean;
  inQuotedMaterial: boolean;
}

/**
 * 将模型传入的 quote 还原到完整原文的引文感知句子与分句语境中，防止跨句引文失配、截断洗白否定词或他人主语、借用无关分句授权。
 */
function locateQuoteContext(question: string, quote: string): QuoteContext {
  let fallback: QuoteContext | undefined;
  for (const part of outsideCodeBlocks(question)) {
    const { sentences, blockQuotes } = splitQuoteAwareSentences(part);
    let idx = part.indexOf(quote);
    while (idx >= 0) {
      const endIdx = idx + quote.length;
      const single = sentences.find((s) => idx >= s.start && endIdx <= s.end);
      let ctx: QuoteContext;
      if (single) {
        const quoteStartInSentence = idx - single.start;
        const quoteEndInSentence = endIdx - single.start;
        const inQuotedMaterial = single.quotes.some((q) =>
          quoteStartInSentence < q.end && quoteEndInSentence > q.start && isQuotedUtteranceOrMaterial(single, q));
        const beforeMasked = single.masked.slice(0, Math.max(0, quoteStartInSentence));
        const afterMasked = single.masked.slice(Math.min(single.masked.length, quoteEndInSentence));
        const segStart = Math.max(beforeMasked.lastIndexOf('，'), beforeMasked.lastIndexOf(',')) + 1;
        const segEndRel = afterMasked.search(/[，,]/);
        const segEnd = segEndRel < 0 ? single.text.length : quoteEndInSentence + segEndRel;
        const segment = single.text.slice(segStart, segEnd).trim();
        const cleanSegment = segment.replace(leadingDirectiveStrip, '').trim() || segment;
        ctx = {
          sentence: single.text,
          parsedSentence: single,
          segment,
          cleanSegment,
          quoteStartInSentence,
          quoteEndInSentence,
          crossesSentence: false,
          inQuotedMaterial,
        };
      } else {
        const crossed = sentences.filter((s) => s.end > idx && s.start < endIdx);
        const firstStart = crossed[0]?.start ?? idx;
        const lastEnd = crossed.at(-1)?.end ?? endIdx;
        const sentence = part.slice(firstStart, lastEnd).trim();
        const inQuotedMaterial = blockQuotes.some((q) => {
          if (!(idx < q.end && endIdx > q.start)) return false;
          const owner = sentences.find((s) => q.start >= s.start && q.end <= s.end);
          if (!owner) return true;
          const rel: QuotedRange = {
            start: q.start - owner.start,
            end: q.end - owner.start,
            innerStart: q.innerStart - owner.start,
            innerEnd: q.innerEnd - owner.start,
            inner: q.inner,
          };
          return isQuotedUtteranceOrMaterial(owner, rel);
        });
        const segment = quote.trim();
        const cleanSegment = segment.replace(leadingDirectiveStrip, '').trim() || segment;
        ctx = {
          sentence,
          crossedSentences: crossed,
          segment,
          cleanSegment,
          quoteStartInSentence: idx - firstStart,
          quoteEndInSentence: endIdx - firstStart,
          crossesSentence: true,
          inQuotedMaterial,
        };
      }
      if (!ctx.inQuotedMaterial) return ctx;
      if (!fallback) fallback = ctx;
      idx = part.indexOf(quote, idx + 1);
    }
  }
  if (fallback) return fallback;
  throw new ToolError('未写入，原话依据与本轮用户原文不符。请在 quote 中逐字复制连续原文，勿改写。');
}

/**
 * 在单个引文感知句子内找出所有位于引号之外的明确写入/更正指令定向分句区间 [start, end]：
 * - 所有触发器只在屏蔽引文区间后的掩码串上匹配，确保跨句/单句引文内的指令绝不产生授权；
 * - 若触发器自身已携带内容（如“请记住项目代号是云帆，我是设计师”），只支配到当前逗号分句末尾；
 * - 若触发器后紧接标点（如“请记住，项目代号是云帆，我是设计师”），仅向后支配紧邻的一个分句。
 */
function explicitSpansInSentence(sent: ParsedSentence, includeCorrection: boolean): [number, number][] {
  const plain = sent.masked.trim();
  if (!plain || hypotheticalPrefix.test(plain) || hypotheticalPhrase.test(sent.masked)) return [];
  const spans: [number, number][] = [];
  const nextComma = (from: number) => {
    const rel = sent.masked.slice(from).search(/[，,]/);
    return rel < 0 ? sent.text.length : from + rel;
  };
  const scan = (pattern: RegExp) => {
    pattern.lastIndex = 0;
    for (const m of sent.masked.matchAll(pattern)) {
      const full = m[0]!;
      const body = m[1]!;
      const offset = m.index! + full.indexOf(body);
      const bodyEnd = offset + body.length;
      const firstComma = nextComma(bodyEnd);
      const tailBeforeComma = sent.text.slice(bodyEnd, firstComma).replace(/[：:\s]+/g, '');
      const spanEnd = tailBeforeComma.length > 0
        ? firstComma
        : (firstComma < sent.text.length ? nextComma(firstComma + 1) : sent.text.length);
      spans.push([offset, spanEnd]);
    }
  };
  scan(writeTriggerPattern);
  scan(baWritePattern);
  if (includeCorrection) scan(correctionTriggerPattern);
  return spans;
}

function findAuthorizedSpan(ctx: QuoteContext, includeCorrection: boolean): string | null {
  if (ctx.inQuotedMaterial) return null;
  if (ctx.crossesSentence) {
    const parts = ctx.crossedSentences ?? [];
    const allCovered = parts.length > 0 && parts.every((s) =>
      explicitSpansInSentence(s, includeCorrection).some(([start, end]) => start === 0 && end >= s.text.length));
    return allCovered ? ctx.sentence : null;
  }
  if (!ctx.parsedSentence) return null;
  const spans = explicitSpansInSentence(ctx.parsedSentence, includeCorrection);
  const hit = spans.find(([start, end]) => ctx.quoteStartInSentence >= start && ctx.quoteEndInSentence <= end);
  return hit ? ctx.parsedSentence.text.slice(hit[0], hit[1]).trim() : null;
}

function detectDomains(text: string): Set<Exclude<Category, 'other'>> {
  const found = new Set<Exclude<Category, 'other'>>();
  for (const [cat, re] of Object.entries(domainClues) as [Exclude<Category, 'other'>, RegExp][]) {
    if (re.test(text)) found.add(cat);
  }
  return found;
}

function extractTokens(text: string, stripPattern: RegExp): Set<string> {
  const tokens = new Set<string>();
  const spaced = text.toLowerCase().replace(stripPattern, ' ');
  for (const chunk of spaced.split(/[\s。，,、.!?！？:：;；"'“”‘’「」『』（）()\[\]【】\-—_的把将是了请我你与跟]+/)) {
    if (!chunk) continue;
    for (const ascii of chunk.match(/[a-z0-9][a-z0-9_-]+/g) ?? []) {
      tokens.add(ascii);
    }
    for (const han of chunk.match(/[\p{Script=Han}]{2,}/gu) ?? []) {
      const chars = [...han];
      for (let i = 0; i < chars.length - 1; i++) tokens.add(chars[i]! + chars[i + 1]!);
    }
  }
  return tokens;
}

function extractDistinctiveTokens(text: string): Set<string> {
  return extractTokens(text, genericTermsForTokens);
}

function tokenOverlapCount(noteText: string, tokens: ReadonlySet<string>): number {
  if (!tokens.size) return 0;
  const hay = noteText.toLowerCase();
  let count = 0;
  for (const tok of tokens) if (hay.includes(tok)) count++;
  return count;
}

function sharesContentAnchor(spanText: string, oldText: string): boolean {
  const oldTokens = extractDistinctiveTokens(oldText);
  return tokenOverlapCount(spanText, oldTokens) > 0;
}

function cleanSlotPhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/["“”「」『』]/g, '')
    .replace(/(?:^|(?<=\s))['‘’]|['‘’](?=$|\s)/g, '')
    .replace(/^[\s，,。！？；;:：]+|[\s，,。！？；;:：]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 归一化实体名或事实键：去掉引号、所有格与可选容器名词（如“项目”“系统”），保留英文词间单空格与中文紧凑串。
 */
function normalizeCompactKey(text: string): string {
  let s = cleanSlotPhrase(text);
  const ofMatch = /^(.+?)\s+of\s+(.+)$/i.exec(s);
  if (ofMatch) s = `${ofMatch[2]} ${ofMatch[1]}`;
  s = s.replace(/(?:'s|’s)\b/g, ' ').replace(/的/g, ' ').replace(containerNounGlobal, ' ');
  return s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([\p{Script=Han}])\s+/gu, '$1')
    .replace(/\s+([\p{Script=Han}])/gu, '$1');
}

function combineCompactParts(object: string, attribute: string): string {
  if (!object) return attribute;
  if (!attribute) return object;
  return /[a-z0-9]$/.test(object) && /^[a-z0-9]/.test(attribute)
    ? `${object} ${attribute}`
    : `${object}${attribute}`;
}

function isCategorySelfSlot(attr: string, category: Category): boolean {
  if (category === 'other') return false;
  return categorySelfSlots[category].test(attr);
}

function isAnyCategorySelfSlot(attr: string): boolean {
  return Object.values(categorySelfSlots).some((re) => re.test(attr));
}

function splitObjectAndAttribute(phrase: string): { object: string; attribute: string; inlineOldHint: string } {
  const clean = cleanSlotPhrase(phrase);
  if (!clean) return { object: '', attribute: '', inlineOldHint: '' };
  // 1. 英文所有格 / of 结构（Y of X / X's Y）
  const ofMatch = /^(.+?)\s+of\s+(.+)$/i.exec(clean);
  if (ofMatch) {
    return { object: normalizeCompactKey(ofMatch[2]!), attribute: cleanSlotPhrase(ofMatch[1]!), inlineOldHint: '' };
  }
  const possMatch = /^(.+?)(?:'s|’s)\s+(.+)$/i.exec(clean);
  if (possMatch) {
    return { object: normalizeCompactKey(possMatch[1]!), attribute: cleanSlotPhrase(possMatch[2]!), inlineOldHint: '' };
  }
  // 2. 中文所有格结构（X 的 Y）：按最后一个“的”切分“哪个对象”和“哪项事实”
  const lastDe = clean.lastIndexOf('的');
  if (lastDe > 0 && lastDe < clean.length - 1) {
    return {
      object: normalizeCompactKey(clean.slice(0, lastDe)),
      attribute: cleanSlotPhrase(clean.slice(lastDe + 1)),
      inlineOldHint: '',
    };
  }
  // 3. 容器名词边界（如“星舟项目代号”→ object=星舟, attribute=代号；“项目代号”→ object='', attribute=代号）
  const zhCont = containerSplitZh.exec(clean);
  if (zhCont) {
    return {
      object: normalizeCompactKey(zhCont[1]!),
      attribute: cleanSlotPhrase(zhCont[2]!),
      inlineOldHint: '',
    };
  }
  const enCont = containerSplitEn.exec(clean);
  if (enCont) {
    const left = normalizeCompactKey(enCont[1]!);
    const right = cleanSlotPhrase(enCont[2]!);
    if (left || (right && !right.includes(' '))) {
      return { object: left, attribute: right, inlineOldHint: '' };
    }
  }
  // 4. 类别自身槽位（如“身份”“称呼”“咖啡偏好”“称呼小竹”）
  if (isAnyCategorySelfSlot(clean)) {
    return { object: '', attribute: clean, inlineOldHint: '' };
  }
  const suf = categorySelfSlotSuffix.exec(clean);
  if (suf) {
    return { object: normalizeCompactKey(suf[1]!), attribute: cleanSlotPhrase(suf[2]!), inlineOldHint: '' };
  }
  const pre = categorySelfSlotPrefix.exec(clean);
  if (pre && pre[2]!.trim().length >= 2) {
    return { object: '', attribute: cleanSlotPhrase(pre[1]!), inlineOldHint: cleanSlotPhrase(pre[2]!) };
  }
  return { object: '', attribute: '', inlineOldHint: '' };
}

interface ParsedUpdateTarget {
  rawPhrase: string;
  normPhrase: string;
  object: string;
  attribute: string;
  oldValueHint: string;
}

/**
 * 从用户更正语句左侧结构化拆出“哪个对象（object）”与“哪项事实（attribute）”，以及可选“从旧值”提示。
 */
function parseUpdateTarget(basisText: string): ParsedUpdateTarget | null {
  let m = replaceConnector.exec(basisText);
  let fromReplace = true;
  if (!m || m.index === undefined) {
    m = negationCorrectionConnector.exec(basisText);
    fromReplace = false;
  }
  if (!m || m.index === undefined) return null;
  let left = basisText.slice(0, m.index).trim();
  let oldValueHint = '';
  if (fromReplace) {
    const fromMatch = /(?:从|由)([^，,。！？；;\s]{1,20})$/.exec(left);
    if (fromMatch && fromMatch.index > 0) {
      oldValueHint = cleanSlotPhrase(fromMatch[1]!);
      left = left.slice(0, fromMatch.index).trim();
    }
  }
  const stripped = cleanSlotPhrase(left.replace(leadingTargetWrapper, ''));
  if (!stripped || stripped === '我') {
    return { rawPhrase: '', normPhrase: '', object: '', attribute: '', oldValueHint };
  }
  const split = splitObjectAndAttribute(stripped);
  return {
    rawPhrase: stripped,
    normPhrase: normalizeCompactKey(stripped),
    object: split.object,
    attribute: split.attribute,
    oldValueHint: oldValueHint || split.inlineOldHint,
  };
}

interface ParsedNoteFact {
  hasKey: boolean;
  normKey: string;
  object: string;
  attribute: string;
  value: string;
}

/**
 * 将已保存记录按键值分隔符（是/：/:/=/is/are）拆为“事实键（对象+事实项）”与“当前值”。
 */
function parseNoteFact(note: Note): ParsedNoteFact {
  const m = kvFactPattern.exec(note.text.trim());
  if (!m) {
    return { hasKey: false, normKey: '', object: '', attribute: '', value: cleanSlotPhrase(note.text) };
  }
  const rawKey = cleanSlotPhrase(m[1]!.replace(/^(?:我的|关于)\s*/, ''));
  const value = cleanSlotPhrase(m[2]!);
  const split = splitObjectAndAttribute(rawKey);
  return {
    hasKey: true,
    normKey: normalizeCompactKey(rawKey),
    object: split.object,
    attribute: split.attribute,
    value,
  };
}

/**
 * 分级核验某条既有记录是否与用户指定的（对象，事实项）一致：
 * - 0：对象或事实项冲突/不符（禁止覆盖）
 * - 1：兼容匹配（例如省略对象名或子阶段前缀匹配）
 * - 2：对象与事实项精确一致（如“星舟代号”或“星舟项目代号”对应 target=(星舟, 代号)）
 */
function matchNoteToTarget(note: Note, target: ParsedUpdateTarget): 0 | 1 | 2 {
  const noteLower = cleanSlotPhrase(note.text);
  if (target.oldValueHint && !noteLower.includes(target.oldValueHint)) return 0;
  const fact = parseNoteFact(note);

  // 情形 1：同时指明了对象与事实项（如“星舟项目的代号”→ object=星舟, attribute=代号）
  if (target.object && target.attribute) {
    if (isAnyCategorySelfSlot(target.attribute)) {
      if (!isCategorySelfSlot(target.attribute, note.category)) return 0;
      return noteLower.includes(target.object) ? 2 : 0;
    }
    if (fact.hasKey) {
      if (!fact.normKey.includes(target.object)) return 0;
      const expectedKey = combineCompactParts(target.object, target.attribute);
      if (fact.normKey === expectedKey) return 2;
      if (fact.attribute) {
        return fact.attribute === target.attribute ? 1 : 0;
      }
      if (fact.normKey.startsWith(target.object) && fact.normKey.endsWith(target.attribute)) return 1;
      if (fact.normKey === target.object && fact.value.startsWith(target.attribute)) return 1;
      return 0;
    }
    return noteLower.includes(target.object) && noteLower.includes(target.attribute) ? 1 : 0;
  }

  // 情形 2：仅指明事实项、未指明具体对象（如“请把项目代号改成云帆”“请把我的身份改成设计师”）
  if (!target.object && target.attribute) {
    if (isAnyCategorySelfSlot(target.attribute)) {
      return isCategorySelfSlot(target.attribute, note.category) ? 1 : 0;
    }
    if (fact.hasKey) {
      if (fact.normKey === target.attribute) return 2;
      if (fact.attribute) return fact.attribute === target.attribute ? 1 : 0;
      if (fact.normKey.endsWith(target.attribute)) return 1;
      if (fact.value.startsWith(target.attribute)) return 1;
      return 0;
    }
    return noteLower.includes(target.attribute) ? 1 : 0;
  }

  // 情形 3：仅指明对象、未指明哪项事实（如“请把星舟项目改成云帆”）
  if (target.object && !target.attribute) {
    if (fact.hasKey) {
      if (fact.normKey === target.object) return 2;
      if (fact.attribute) return 0;
      return fact.normKey.includes(target.object) ? 1 : 0;
    }
    return noteLower.includes(target.object) ? 1 : 0;
  }

  // 情形 4：未含“的”或容器边界的完整短语（如“请把星舟代号改成云帆”“请把设备改成 MacBook”）
  if (target.normPhrase) {
    if (fact.hasKey) {
      if (fact.normKey === target.normPhrase) return 2;
      if (fact.attribute && fact.attribute === target.normPhrase) return 1;
      return 0;
    }
    return noteLower.includes(target.normPhrase) ? 1 : 0;
  }
  return 1;
}

/**
 * 核验待更新记录 old 是否为用户本次更正语句唯一且可靠指向的既有事实：
 * 1. 当语句具备“把 X 改成/改为/不是 Y”结构时，分离对象与事实项核对 old，任一不符（即使同类别仅 1 条）均拒绝覆盖；
 * 2. 同类别存在多条记录时，old 必须严格优于同类其他记录，无法唯一确认时保守拒绝让模型澄清；
 * 3. 无显式槽位结构且同类多条时，要求 old 在特征词上有非零且严格唯一的命中。
 */
function verifyUpdateTarget(basisText: string, old: Note, allNotes: readonly Note[]): string | null {
  const peers = old.category === 'nickname' && old.section === 'about'
    ? allNotes.filter((n) => n.section === 'about' && n.category === 'nickname')
    : allNotes.filter((n) => n.category === old.category);

  const target = parseUpdateTarget(basisText);
  if (target && (target.object || target.attribute || target.normPhrase || target.oldValueHint)) {
    const oldTier = matchNoteToTarget(old, target);
    if (oldTier === 0) {
      return '未更新，目标记忆与用户指明的对象或具体事实不符，请核对目标记录或向用户确认';
    }
    if (peers.length > 1) {
      for (const peer of peers) {
        if (peer.id === old.id) continue;
        if (matchNoteToTarget(peer, target) >= oldTier) {
          return '未更新，同类别存在多条相近记录，无法唯一确认待修改的目标，请先向用户澄清';
        }
      }
    }
    return null;
  }

  if (peers.length > 1) {
    const primaryTokens = extractDistinctiveTokens(basisText);
    const oldPrimary = tokenOverlapCount(old.text, primaryTokens);
    if (oldPrimary === 0) {
      return '未更新，同类别存在多条记录且本次表述未唯一指明目标，请先向用户澄清要修改哪一条';
    }
    for (const peer of peers) {
      if (peer.id === old.id) continue;
      if (tokenOverlapCount(peer.text, primaryTokens) >= oldPrimary) {
        return '未更新，同类别存在多条相近记录，无法唯一确认待修改的目标，请先向用户澄清';
      }
    }
  }
  return null;
}

/**
 * 判断授权分句是否明确指向待更新的旧记录 old，防止拿一项保存/更正请求去覆盖无关旧记录（尤其手改记录）。
 */
function isUpdateAuthorizedForOld(spanText: string, old: Note, targetCategory: Category, allNotes: readonly Note[]): boolean {
  if (old.category !== 'other' && targetCategory !== 'other' && targetCategory !== old.category) {
    return false;
  }
  if (verifyUpdateTarget(spanText, old, allNotes)) return false;
  const domains = detectDomains(spanText);
  const anchor = sharesContentAnchor(spanText, old.text);
  const domainMatches = domains.has(old.category as Exclude<Category, 'other'>) ||
    (old.section === 'about' && old.category === 'other' && domains.has('identity'));
  // 若明确提到其他领域且与旧记录内容毫无重合，不能拿来覆盖旧记录
  if (domains.size > 0 && !domainMatches && !anchor) return false;
  const hasUpdateIntent = updateIntentPattern.test(spanText);
  if (hasUpdateIntent) {
    if (old.origin === 'manual' && !domainMatches && !anchor && !genericMemoryTarget.test(spanText)) {
      return false;
    }
    return true;
  }
  // 纯“请记住...”无更正意图时：不能覆盖手改记录，且必须命中对应领域或旧记录锚点
  if (old.origin === 'manual') return false;
  return domainMatches || anchor;
}

function hasAnyExplicitWrite(question: string): boolean {
  if (noRetention(question)) return false;
  for (const block of outsideCodeBlocks(question)) {
    const { sentences } = splitQuoteAwareSentences(block);
    if (sentences.some((s) => explicitSpansInSentence(s, true).length > 0)) return true;
  }
  return false;
}

/**
 * 在不依赖关键词白名单的前提下，识别指向既有记录精确（对象，事实项）键的祈使更正分句（如“请把青松预算改成二十万”或“Please update Project Alpha's codename to Nova”）。
 */
function matchesExactTargetUpdateClause(segment: string, maskedSegment: string, old: Note, allNotes: readonly Note[]): boolean {
  const plain = maskedSegment.trim();
  if (!plain || hypotheticalPrefix.test(plain) || !imperativeUpdateStart.test(plain)) return false;
  const target = parseUpdateTarget(segment);
  if (!target || (!target.object && !target.attribute && !target.normPhrase)) return false;
  if (matchNoteToTarget(old, target) !== 2) return false;
  return verifyUpdateTarget(segment, old, allNotes) === null;
}

function findExactTargetUpdateSpan(ctx: QuoteContext, old: Note, allNotes: readonly Note[]): string | null {
  if (ctx.inQuotedMaterial || ctx.crossesSentence || !ctx.parsedSentence) return null;
  const beforeMasked = ctx.parsedSentence.masked.slice(0, Math.max(0, ctx.quoteStartInSentence));
  const afterMasked = ctx.parsedSentence.masked.slice(Math.min(ctx.parsedSentence.masked.length, ctx.quoteEndInSentence));
  const segStart = Math.max(beforeMasked.lastIndexOf('，'), beforeMasked.lastIndexOf(',')) + 1;
  const segEndRel = afterMasked.search(/[，,]/);
  const segEnd = segEndRel < 0 ? ctx.parsedSentence.text.length : ctx.quoteEndInSentence + segEndRel;
  const maskedSeg = ctx.parsedSentence.masked.slice(segStart, segEnd);
  return matchesExactTargetUpdateClause(ctx.segment, maskedSeg, old, allNotes) ? ctx.segment : null;
}

function hasExactTargetUpdate(question: string, allNotes: readonly Note[]): boolean {
  if (noRetention(question) || !allNotes.length) return false;
  for (const block of outsideCodeBlocks(question)) {
    const { sentences } = splitQuoteAwareSentences(block);
    for (const s of sentences) {
      if (!s.masked.trim() || hypotheticalPrefix.test(s.masked.trim())) continue;
      let segStart = 0;
      for (let i = 0; i <= s.masked.length; i++) {
        if (i < s.masked.length && s.masked[i] !== '，' && s.masked[i] !== ',') continue;
        const seg = s.text.slice(segStart, i).trim();
        const maskedSeg = s.masked.slice(segStart, i);
        segStart = i + 1;
        if (!seg) continue;
        if (allNotes.some((n) => matchesExactTargetUpdateClause(seg, maskedSeg, n, allNotes))) return true;
      }
    }
  }
  return false;
}

function checkThirdParty(ctx: QuoteContext, quote: string): string | null {
  const cleanQuote = quote.trim().replace(leadingDirectiveStrip, '').trim();
  for (const candidate of [ctx.cleanSegment, ctx.segment, cleanQuote, quote.trim()]) {
    if (!candidate) continue;
    const m = thirdPartySubject.exec(candidate);
    if (m && !addressesUser.test(candidate)) return m[0]!;
  }
  // 检查分句内位于 quote 紧前方的非第一人称主语（如“请记住，其实我爸喜欢摄影”中的“我爸”）
  const qIdx = ctx.cleanSegment.indexOf(quote);
  if (qIdx > 0 && !addressesUser.test(ctx.cleanSegment)) {
    const prefix = ctx.cleanSegment.slice(0, qIdx).trim();
    if (prefix && !jointUserSubject.test(prefix)) {
      const m = thirdPartyBeforeQuote.exec(prefix);
      if (m?.[1]) return m[1];
    }
  }
  return null;
}

/**
 * 校验精简概括与完整原话语境的一致性：
 * 1. quote 必须逐字连续存在于本轮用户非代码块原话中；
 * 2. 双向否定极性一致性（始终对照完整分句 cleanSegment 与 summary，防止截断去否定或凭空添否定）；
 * 3. 若进行了概括（summary !== quote），禁止引入原话未出现的数字或 ASCII 词元，且核心内容须主要源自 quote。
 */
function verifyEvidence(question: string, summary: string, quote: string): QuoteContext {
  const ctx = locateQuoteContext(question, quote);
  if (quote.length < 2 || summary.length < 2 || unsafe.test(question) || unsafe.test(quote) || unsafe.test(summary) ||
      /[\r\n\0]/.test(quote) || /[\r\n\0]/.test(summary)) {
    throw new ToolError('未写入，只允许本次用户提供的非敏感事实');
  }

  // 双向否定极性校验（对照完整分句语境，即使省略 quote 也会检测到左侧被截断的否定词）
  const contextNeg = hasNegation(ctx.cleanSegment) || hasNegation(quote);
  const summaryNeg = hasNegation(summary);
  if (contextNeg && !summaryNeg) {
    throw new ToolError('未写入，内容遗漏了原话语境中的否定或限制语义，请保留完整含义。');
  }
  if (!contextNeg && summaryNeg) {
    throw new ToolError('未写入，概括引入了原话中不存在的否定语义，请忠实保留原意。');
  }

  if (summary === quote) return ctx;

  const lowerQuote = quote.toLowerCase();
  // 禁止引入 quote 中不存在的数字或 ASCII 词元/代号
  for (const token of summary.match(/\d+|[a-zA-Z][a-zA-Z0-9_-]*/g) ?? []) {
    if (token.length >= 2 && !lowerQuote.includes(token.toLowerCase())) {
      throw new ToolError('未写入，概括包含原话依据中未出现的数字或英文标识，请仅概括用户原话中的明确事实。');
    }
    if (/^\d+$/.test(token) && !lowerQuote.includes(token)) {
      throw new ToolError('未写入，概括包含原话依据中未出现的数字，请核对原话依据。');
    }
  }

  // 剥离常见结构化标签前缀与虚词后，校验核心内容直接来源于 quote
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
    const ctx = verifyEvidence(question, summary, quote);

    if (old && touched.has(old.id)) throw new ToolError('该条记忆本轮已经处理');
    if (type !== undefined && !Object.hasOwn(categories, type)) throw new ToolError(categoryField.description);
    if (sectionValue !== undefined && sectionValue !== 'about' && sectionValue !== 'memory') {
      throw new ToolError('无效分区，仅支持 about 或 memory');
    }

    // 拦截翻译、台词、转述等被引用的语句材料（区分用户陈述中仅用引号标出的短名称或代号）
    if (ctx.inQuotedMaterial) {
      throw new ToolError('未写入，引文、翻译或台词材料中的内容不能保存为用户的长期背景或记忆');
    }
    // 拦截假设、举例与引号内测试句
    if (hypotheticalPrefix.test(ctx.sentence) || hypotheticalPhrase.test(ctx.sentence) ||
        hypotheticalPrefix.test(ctx.cleanSegment)) {
      throw new ToolError('未写入，假设、举例或引文内容不能保存为长期背景或记忆');
    }
    // 拦截临时或角色扮演要求
    if (temporaryPattern.test(ctx.sentence) || temporaryPattern.test(ctx.cleanSegment) || temporaryPattern.test(quote)) {
      throw new ToolError('未写入，临时或单次对话要求不能保存为长期背景或记忆');
    }

    const targetCategory: Category = (type as Category | undefined) ?? old?.category ?? 'other';
    const targetSection: Section = old ? old.section : ((sectionValue as Section | undefined) ?? suggestedSection(targetCategory));

    const authorizedSpan = findAuthorizedSpan(ctx, Boolean(old))
      ?? (old ? findExactTargetUpdateSpan(ctx, old, state.notes) : null);
    // 无论自动了解开关状态，更新已有记录前先核验目标对象匹配与同类多条唯一性，严禁仅凭模型 ref 或泛用词重合覆盖他人/他项记录
    if (old) {
      const targetErr = verifyUpdateTarget(authorizedSpan ?? ctx.cleanSegment, old, state.notes);
      if (targetErr) throw new ToolError(targetErr);
    }

    const isExplicit = Boolean(authorizedSpan) && (!old || isUpdateAuthorizedForOld(authorizedSpan!, old, targetCategory, state.notes));
    if (!state.learn && !isExplicit) {
      throw new ToolError('自动了解已关闭，仅接受明确指向该事实或目标记录的保存与更正请求');
    }

    // 防止在自动了解开启时跨领域误覆盖已有记录（例如用项目事实覆盖身份或称呼）
    if (old && !isExplicit) {
      const segDomains = detectDomains(ctx.cleanSegment);
      const matchesOld = segDomains.has(old.category as Exclude<Category, 'other'>) ||
        (old.section === 'about' && old.category === 'other' && segDomains.has('identity')) ||
        sharesContentAnchor(ctx.cleanSegment, old.text);
      if (segDomains.size > 0 && !matchesOld) {
        throw new ToolError('未更新，新事实与目标记忆所属领域不符，请确认目标记录或改用保存');
      }
    }

    // 助手新建记录分区强绑定：项目资料与其他具体事实只能存入按需 memory，不得由模型指定进入关于你默认背景。
    if (!old && targetSection === 'about' && (targetCategory === 'project' || targetCategory === 'other')) {
      throw new ToolError('未写入，项目资料与其他具体事实属于按需记忆，不能写入「关于你」默认背景');
    }
    if (old && targetSection === 'about' && targetCategory === 'project') {
      throw new ToolError('未写入，项目资料不能归类到「关于你」默认背景');
    }

    // 他人陈述防护：基于剥离前置指令后的完整分句识别主语，防止截断主语后把他人爱好写成用户背景。
    const thirdParty = checkThirdParty(ctx, quote);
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

  // 复用执行时的授权边界，避免向模型提供本轮不可能执行的写操作。
  const canSave = () => book.read().learn || hasAnyExplicitWrite(question);
  const canUpdate = () => canSave() || hasExactTargetUpdate(question, book.read().notes);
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
    if (id === memoryIds.save) return canSave();
    if (id === memoryIds.update) return canUpdate();
    return id === memoryIds.forget;
  }
  return { tools, current, modified, available, approveDeletion };
}
