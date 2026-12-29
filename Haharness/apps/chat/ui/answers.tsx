import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import type { Element as HastElement, ElementContent as HastElementContent, Root as HastRoot, RootContent as HastRootContent } from 'hast';
import 'katex/dist/katex.min.css';
import { Check, Copy, ChevronDown, ChevronUp, ChevronsDownUp, ChevronsUpDown, ExternalLink } from 'lucide-react';
import { publicUrl } from '../src/desktop/protocol.js';

export interface InlineCitation {
  key: string;
  badge?: number | undefined;
  label?: string | undefined;
  onOpen?: (() => void) | undefined;
}

export function Link({ url, children }: { url: string; children: React.ReactNode }) {
  const [failed, setFailed] = useState(false);
  const parsed = publicUrl(url);
  if (!parsed) return <span>{children}</span>;
  return <button className="safe-link" title={parsed} onClick={() => {
    void window.chat.openLink(parsed).catch(() => setFailed(true));
  }}>{children}<ExternalLink/>{failed && ' 无法打开'}</button>;
}

function CodeBlock({ children, language }: { children: React.ReactNode; language: string }) {
  const code = useRef<HTMLPreElement>(null);
  const [feedback, set] = useState('');
  const [closed, fold] = useState(false);
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => set(''), 1600);
    return () => clearTimeout(timer);
  }, [feedback]);
  return <div className="code-block">
    <div><button onClick={() => fold(!closed)} aria-expanded={!closed}>
      {closed ? <ChevronDown/> : <ChevronUp/>}{language || '代码'}</button>
      <button title="复制代码" onClick={async () => {
        try { await window.chat.copyText((code.current?.textContent ?? '').replace(/\n$/, '')); set('已复制'); }
        catch { set('请手动复制'); }
      }}>{feedback === '已复制' ? <Check/> : <Copy/>}{feedback || '复制'}</button>
    </div>
    <pre hidden={closed} ref={code}>{children}</pre>
  </div>;
}

const citationToken = /【(r\d+|资料\d+)】/g;

function hasClass(node: HastElement, name: string): boolean {
  const cls: unknown = node.properties?.className;
  if (Array.isArray(cls)) return cls.includes(name);
  return typeof cls === 'string' && cls.split(/\s+/).includes(name);
}

function rehypeCitations(citations?: ReadonlyMap<string, InlineCitation>) {
  return () => (tree: HastRoot) => {
    if (!citations || citations.size === 0) return;
    const map = citations;
    function walk(parent: HastRoot | HastElement) {
      const next: (HastRootContent | HastElementContent)[] = [];
      let changed = false;
      for (const child of parent.children) {
        if (child.type === 'element') {
          if (child.tagName !== 'code' && child.tagName !== 'pre' && child.tagName !== 'script' &&
              child.tagName !== 'style' && !hasClass(child, 'katex')) {
            walk(child);
          }
          next.push(child);
          continue;
        }
        if (child.type !== 'text' || !child.value.includes('【')) {
          next.push(child);
          continue;
        }
        citationToken.lastIndex = 0;
        let last = 0;
        let matched = false;
        for (const m of child.value.matchAll(citationToken)) {
          const key = m[1]!;
          const hit = map.get(key);
          if (!hit) continue;
          matched = true;
          const idx = m.index!;
          if (idx > last) next.push({ type: 'text', value: child.value.slice(last, idx) });
          if (hit.badge !== undefined && hit.onOpen) {
            next.push({
              type: 'element',
              tagName: 'cite',
              properties: { 'data-cite-key': key },
              children: [{ type: 'text', value: String(hit.badge) }],
            });
          }
          last = idx + m[0].length;
        }
        if (matched) {
          changed = true;
          if (last < child.value.length) next.push({ type: 'text', value: child.value.slice(last) });
        } else {
          next.push(child);
        }
      }
      if (changed) {
        if (parent.type === 'root') parent.children = next as HastRootContent[];
        else parent.children = next as HastElementContent[];
      }
    }
    walk(tree);
  };
}

const baseComponents: Components = {
  img: ({ alt }) => <span>{alt}</span>,
  a: ({ href, children }) => <Link url={href ?? ''}>{children}</Link>,
  table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
  pre: ({ node, children }) => {
    const child = node?.children[0];
    const language = child?.type === 'element' ? String(child.properties.className).match(/language-([\w+-]+)/)?.[1] : '';
    return <CodeBlock language={language ?? ''}>{children}</CodeBlock>;
  },
};

// 折叠和目录共用同一份正文，保留代码块状态和横向滚动位置。
export const Body = memo(function Body({ text, citations }: {
  text: string;
  citations?: ReadonlyMap<string, InlineCitation> | undefined;
}) {
  const rehypePlugins = useMemo(() => {
    const plugins: NonNullable<React.ComponentProps<typeof Markdown>['rehypePlugins']> = [
      [rehypeKatex, { trust: false, maxExpand: 500, maxSize: 15 }],
      rehypeHighlight,
    ];
    if (citations && citations.size > 0) plugins.push(rehypeCitations(citations));
    return plugins;
  }, [citations]);

  const components = useMemo<Components>(() => {
    if (!citations || citations.size === 0) return baseComponents;
    return {
      ...baseComponents,
      cite: (props) => {
        const key = (props as Record<string, unknown>)['data-cite-key'];
        const item = typeof key === 'string' ? citations.get(key) : undefined;
        if (!item?.onOpen || item.badge === undefined) return <cite>{props.children}</cite>;
        return <button type="button" className="inline-cite" title={item.label}
          aria-label={item.label} onClick={item.onOpen}>{item.badge}</button>;
      },
    };
  }, [citations]);

  return <Markdown remarkPlugins={[remarkGfm, remarkMath]}
    rehypePlugins={rehypePlugins}
    skipHtml components={components}>{text}</Markdown>;
});

const headings = 'h1,h2,h3,h4,h5,h6';

export type Locate = (target: () => Element | null | undefined) => void;

export function useAnswer(text: string, live: boolean, locate: Locate, citations?: ReadonlyMap<string, InlineCitation>) {
  const deferred = useDeferredValue(text);
  const container = useRef<HTMLDivElement>(null);
  const [collapsed, fold] = useState(false);
  const [sections, setSections] = useState<string[]>([]);
  const [tall, setTall] = useState(false);
  useEffect(() => {
    if (live) { fold(false); return; }
    const el = container.current;
    const nodes = el?.querySelectorAll(headings) ?? [];
    setSections(Array.from(nodes, (node) => node.textContent ?? ''));
    setTall(!!el && el.scrollHeight >= 520);
  }, [live, text]);

  const showToc = !live && (sections.length >= 3 || (sections.length >= 2 && (text.length >= 420 || tall)));
  const label = collapsed ? '展开回答' : '收起回答';
  const toggle = !live && (showToc || text.length > 1000) &&
    <button className="icon fold-reply" title={label} aria-label={label} aria-expanded={!collapsed}
      onClick={() => {
        fold(!collapsed);
        if (collapsed) locate(() => container.current);
      }}>
      {collapsed ? <ChevronsUpDown/> : <ChevronsDownUp/>}
    </button>;
  const content = <>
    {showToc && <details className="reading">
      <summary>目录</summary>
      {sections.map((title, i) => <button key={i} onClick={(e) => {
        e.currentTarget.closest('details')!.open = false;
        fold(false);
        locate(() => container.current?.querySelectorAll(headings)[i]);
      }}>{title}</button>)}
    </details>}
    <div ref={container} className="markdown" hidden={!live && collapsed} dir="auto">
      <Body text={live ? deferred : text} citations={citations}/>
    </div>
  </>;
  return { content, toggle };
}
