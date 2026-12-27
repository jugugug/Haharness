/**
 * 从回答的 Markdown 原文中提取界面真正向用户展示的可见正文，用于语音朗读（TTS）。
 * 与 answers.tsx 中 react-markdown（skipHtml + img 仅显示 alt + a 仅显示链接文字）保持一致：
 * - 移除 HTML 注释、script/style、块级与行内原始 HTML 标签
 * - 移除 Markdown 链接目标 URL/标题、图片 URL/标题与不可见的引用定义
 * - 保留链接可见文本、图片替代文本、正文/标题/列表/表格可见文字与代码块内容
 */

const htmlBlockStartRe =
  /^[ \t]{0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|>|\/|$)/i;

const refDefRe =
  /^[ \t]{0,3}\[(?!\^)([^\]]+)\]:[ \t]*(?:<[^>\n]+>|\S+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/;

function findClosingBracket(src: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findClosingParen(src: string, openIndex: number): number {
  let depth = 0;
  let quote: '"' | "'" | '' = '';
  for (let i = openIndex; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function stripLinksAndImages(src: string, definedRefs: ReadonlySet<string>): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] === '\\' && i + 1 < src.length) {
      out += src[i]! + src[i + 1]!;
      i += 2;
      continue;
    }
    const isImage = src[i] === '!' && src[i + 1] === '[';
    const isBracket = src[i] === '[';
    if (isImage || isBracket) {
      const bracketStart = isImage ? i + 1 : i;
      const bracketEnd = findClosingBracket(src, bracketStart);
      if (bracketEnd > bracketStart) {
        const inner = src.slice(bracketStart + 1, bracketEnd);
        const after = bracketEnd + 1;
        // 1. 内联形式：[label](url "title") 或 ![alt](url "title")
        if (src[after] === '(') {
          const parenEnd = findClosingParen(src, after);
          if (parenEnd > after) {
            out += isImage ? inner : stripLinksAndImages(inner, definedRefs);
            i = parenEnd + 1;
            continue;
          }
        }
        // 2. 引用形式：[label][ref] / [label][] / ![alt][ref]
        if (src[after] === '[') {
          const refEnd = findClosingBracket(src, after);
          if (refEnd > after) {
            const rawRef = src.slice(after + 1, refEnd).trim() || inner.trim();
            if (isImage || definedRefs.has(rawRef.toLowerCase())) {
              out += isImage ? inner : stripLinksAndImages(inner, definedRefs);
              i = refEnd + 1;
              continue;
            }
          }
        }
        // 3. 简写引用形式：[ref] 或 ![alt]（仅当 ref 已定义）
        if (definedRefs.has(inner.trim().toLowerCase())) {
          out += isImage ? inner : stripLinksAndImages(inner, definedRefs);
          i = after;
          continue;
        }
      }
    }
    out += src[i]!;
    i++;
  }
  return out;
}

function stripRawHtmlBlocks(src: string): string {
  const lines = src.split('\n');
  const out: string[] = [];
  let inHtmlBlock = false;
  for (const line of lines) {
    if (inHtmlBlock) {
      if (!line.trim()) {
        inHtmlBlock = false;
        out.push('');
      }
      continue;
    }
    if (htmlBlockStartRe.test(line)) {
      inHtmlBlock = true;
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

export function extractVisibleSpeechText(markdown: string): string {
  if (typeof markdown !== 'string' || !markdown.trim()) return '';
  let text = markdown.replace(/\r\n?/g, '\n');

  // 1. 保护围栏代码块（界面会原样显示代码正文，仅去掉围栏标记行）
  const protectedBlocks: string[] = [];
  const hold = (visible: string) => {
    const token = `\uE000CODE_${protectedBlocks.length}\uE001`;
    protectedBlocks.push(visible);
    return token;
  };
  {
    const lines = text.split('\n');
    const kept: string[] = [];
    let fenceChar = '';
    let fenceLen = 0;
    let codeLines: string[] = [];
    for (const line of lines) {
      if (!fenceChar) {
        const open = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
        if (open) {
          fenceChar = open[1]![0]!;
          fenceLen = open[1]!.length;
          codeLines = [];
          continue;
        }
        kept.push(line);
      } else {
        const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
        if (closeRe.test(line)) {
          kept.push(hold(codeLines.join('\n')));
          fenceChar = '';
          fenceLen = 0;
          codeLines = [];
        } else {
          codeLines.push(line);
        }
      }
    }
    if (fenceChar) kept.push(hold(codeLines.join('\n')));
    text = kept.join('\n');
  }

  // 2. 保护行内代码片段（界面可见，仅去掉反引号）
  {
    let out = '';
    let i = 0;
    while (i < text.length) {
      if (text[i] === '`') {
        let len = 0;
        while (i + len < text.length && text[i + len] === '`') len++;
        const ticks = '`'.repeat(len);
        const end = text.indexOf(ticks, i + len);
        if (end >= 0) {
          let inner = text.slice(i + len, end);
          if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ') && inner.trim()) {
            inner = inner.slice(1, -1);
          }
          out += hold(inner);
          i = end + len;
          continue;
        }
      }
      out += text[i]!;
      i++;
    }
    text = out;
  }

  // 3. 移除 HTML 注释（含未闭合注释）、script/style、声明/CDATA 及原始块级 HTML（与 skipHtml 一致）
  text = text.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  text = text.replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '');
  text = text.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  text = text.replace(/<!DOCTYPE\b[^>]*>/gi, '');
  text = text.replace(/<\?[\s\S]*?\?>/g, '');
  text = stripRawHtmlBlocks(text);

  // 4. 保留常见自动链接可见文本，并移除其余行内 HTML 标签
  text = text.replace(/<(https?:\/\/[^\s<>]+)>/gi, '$1');
  text = text.replace(/<mailto:([^\s<>]+)>/gi, '$1');
  text = text.replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^<>]*)?\/?>/g, '');

  // 5. 收集并移除不可见的 Markdown 引用链接定义
  const definedRefs = new Set<string>();
  text = text.split('\n').filter((line) => {
    const match = refDefRe.exec(line);
    if (!match) return true;
    definedRefs.add(match[1]!.trim().toLowerCase());
    return false;
  }).join('\n');

  // 6. 提取链接与图片中实际显示的文字 / alt，移除隐藏 URL 与标题
  text = stripLinksAndImages(text, definedRefs);

  // 7. 清理脚注标记与常见 Markdown 排版符号
  text = text.replace(/^[ \t]{0,3}\[\^[^\]]+\]:[ \t]*/gm, '');
  text = text.replace(/\[\^[^\]]+\]/g, '');
  text = text.replace(/^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/gm, '');
  text = text.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '');
  text = text.replace(/[ \t]+#+[ \t]*$/gm, '');
  text = text.replace(/^[ \t]{0,3}(?:>[ \t]?)+/gm, '');
  text = text.replace(/^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+/gm, '');
  text = text.replace(/^[ \t]*[-*+][ \t]+/gm, '');
  text = text.replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/gm, '');
  text = text.split('\n').map((line) => {
    const trimmed = line.trim();
    if (trimmed.includes('|') && (trimmed.startsWith('|') || trimmed.endsWith('|'))) {
      return trimmed.replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()).filter(Boolean).join('，');
    }
    return line;
  }).join('\n');
  text = text.replace(/(\*\*|__|~~)([^\n]+?)\1/g, '$2');
  text = text.replace(/(^|[^\w*])\*([^\s*\n](?:[^\n]*?[^\s*\n])?)\*(?=[^\w*]|$)/g, '$1$2');
  text = text.replace(/(^|[^\w_])_([^\s_\n](?:[^\n]*?[^\s_\n])?)_(?=[^\w_]|$)/g, '$1$2');
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1');

  // 8. 恢复受保护的代码可见正文
  text = text.replace(/\uE000CODE_(\d+)\uE001/g, (_, idx: string) => protectedBlocks[Number(idx)] ?? '');

  // 9. 规范化空白与段落
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
