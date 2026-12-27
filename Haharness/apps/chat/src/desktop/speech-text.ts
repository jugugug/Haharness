import type { Element, ElementContent, Root, RootContent } from 'hast';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

/**
 * 从回答的 Markdown 原文中提取界面真正向用户展示的可见正文，用于语音朗读（TTS）。
 * 复用与 ui/answers.tsx 一致的 Markdown 解析栈：
 * - remark-parse + remark-gfm + remark-math
 * - remark-rehype（allowDangerousHtml: false，等价于 react-markdown 的 skipHtml）
 * - a 仅取可见子节点（忽略 href/title），img 仅取 alt（忽略 src/title）
 * - 不可见的跨行引用定义与未被引用的 GFM 脚注定义由语法树自然剔除
 * - 代码块与行内代码原文按原样保留，仅在宿主侧执行单次解析，杜绝二次清理破坏可见代码正文
 */
const speechProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkRehype, { allowDangerousHtml: false });

const blockTags = new Set([
  'address', 'article', 'aside', 'blockquote', 'dd', 'details', 'dialog', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'ul',
]);

function hasClass(node: Element, name: string): boolean {
  const cls: unknown = node.properties?.className;
  if (Array.isArray(cls)) return cls.map(String).includes(name);
  if (typeof cls === 'string') return cls.split(/\s+/).includes(name);
  return false;
}

function isSyntheticFootnoteHeading(node: Element): boolean {
  return node.tagName === 'h2' && node.properties?.id === 'footnote-label' && hasClass(node, 'sr-only');
}

function isFootnoteBackref(node: Element): boolean {
  return !!node.properties && 'dataFootnoteBackref' in node.properties;
}

function isFootnoteSupRef(node: Element): boolean {
  if (node.tagName !== 'sup' || node.children.length !== 1) return false;
  const only = node.children[0];
  return only?.type === 'element' && !!only.properties && 'dataFootnoteRef' in only.properties;
}

function collectRawText(nodes: readonly (RootContent | ElementContent)[]): string {
  let out = '';
  for (const child of nodes) {
    if (child.type === 'text') {
      out += child.value;
    } else if (child.type === 'element') {
      if (child.tagName === 'br') out += '\n';
      else out += collectRawText(child.children);
    }
  }
  return out;
}

function extractInline(nodes: readonly (RootContent | ElementContent)[]): string {
  let out = '';
  let lastWasCode = false;

  const pushPlain = (raw: string) => {
    const norm = raw.replace(/[ \t\f\v]+/g, ' ');
    if (!norm) return;
    if (!lastWasCode && out.endsWith(' ') && norm.startsWith(' ')) {
      out += norm.slice(1);
    } else {
      out += norm;
    }
    lastWasCode = false;
  };

  const pushCode = (raw: string) => {
    if (!raw) return;
    out += raw;
    lastWasCode = true;
  };

  const visit = (list: readonly (RootContent | ElementContent)[]) => {
    for (const child of list) {
      if (child.type === 'text') {
        pushPlain(child.value);
      } else if (child.type === 'element') {
        const tag = child.tagName;
        if (tag === 'img') {
          const alt = typeof child.properties?.alt === 'string' ? child.properties.alt : '';
          pushPlain(alt);
        } else if (tag === 'br') {
          out += '\n';
          lastWasCode = false;
        } else if (tag === 'hr' || tag === 'input') {
          // 视觉分隔线与 GFM 任务勾选框不含朗读正文
        } else if (isFootnoteBackref(child) || isFootnoteSupRef(child)) {
          // 跳过 GFM 脚注自动生成的上标序号与返回箭头 ↩
        } else if (tag === 'code') {
          pushCode(collectRawText(child.children));
        } else {
          visit(child.children);
        }
      }
    }
  };

  visit(nodes);
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

function extractTableRows(node: Element, rows: string[]): void {
  for (const child of node.children) {
    if (child.type !== 'element') continue;
    if (child.tagName === 'tr') {
      const cells: string[] = [];
      for (const cell of child.children) {
        if (cell.type === 'element' && (cell.tagName === 'th' || cell.tagName === 'td')) {
          const text = extractInline(cell.children);
          if (text) cells.push(text);
        }
      }
      if (cells.length) rows.push(cells.join('，'));
    } else {
      extractTableRows(child, rows);
    }
  }
}

function extractBlocks(nodes: readonly (RootContent | ElementContent)[]): string[] {
  const blocks: string[] = [];
  let inlineBuf: (RootContent | ElementContent)[] = [];

  const flushInline = () => {
    if (!inlineBuf.length) return;
    const text = extractInline(inlineBuf);
    inlineBuf = [];
    if (text) blocks.push(text);
  };

  for (const child of nodes) {
    if (child.type === 'element' && blockTags.has(child.tagName)) {
      flushInline();
      const tag = child.tagName;
      if (tag === 'hr' || isSyntheticFootnoteHeading(child)) {
        continue;
      }
      if (tag === 'pre') {
        const code = collectRawText(child.children).replace(/\r\n?/g, '\n').replace(/\n$/, '');
        if (code.trim()) blocks.push(code);
        continue;
      }
      if (tag === 'table') {
        const rows: string[] = [];
        extractTableRows(child, rows);
        if (rows.length) blocks.push(rows.join('\n'));
        continue;
      }
      if (tag === 'p' || /^h[1-6]$/.test(tag)) {
        const text = extractInline(child.children);
        if (text) blocks.push(text);
        continue;
      }
      blocks.push(...extractBlocks(child.children));
    } else if (child.type === 'text' || child.type === 'element') {
      inlineBuf.push(child);
    }
  }

  flushInline();
  return blocks;
}

export function extractVisibleSpeechText(markdown: string): string {
  if (typeof markdown !== 'string' || !markdown.trim()) return '';
  const normalized = markdown.replace(/\r\n?/g, '\n');
  const tree = speechProcessor.runSync(speechProcessor.parse(normalized)) as Root;
  return extractBlocks(tree.children).join('\n\n').trim();
}
