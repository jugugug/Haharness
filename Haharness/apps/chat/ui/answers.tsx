import { memo, useDeferredValue, useEffect, useRef, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { Check, Copy, ChevronDown, ChevronUp, ExternalLink, ListTree } from 'lucide-react';
import { publicUrl } from '../src/desktop/protocol.js';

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

const components: Components = {
  img: ({ alt }) => <span>{alt}</span>,
  a: ({ href, children }) => <Link url={href ?? ''}>{children}</Link>,
  table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
  pre: ({ node, children }) => {
    const child = node?.children[0];
    const language = child?.type === 'element' ? String(child.properties.className).match(/language-([\w+-]+)/)?.[1] : '';
    return <CodeBlock language={language ?? ''}>{children}</CodeBlock>;
  },
};

// 保持组件身份，流式追加时保留代码折叠和横向滚动位置。
export const Answer = memo(function Answer({ text, live }: { text: string; live: boolean }) {
  const deferred = useDeferredValue(text);
  const container = useRef<HTMLDivElement>(null);
  const [collapsed, fold] = useState(false);
  const [sections, set] = useState<string[]>([]);
  useEffect(() => {
    if (live) { fold(false); set([]); return; }
    const nodes = container.current?.querySelectorAll('h1,h2,h3,h4,h5,h6') ?? [];
    set(Array.from(nodes, (node) => node.textContent ?? ''));
  }, [live, text]);
  return <>
    {!live && (sections.length > 1 || text.length > 1000) && <div className="reading">
      {sections.length > 1 && <details>
        <summary><ListTree/> 目录 · {sections.length}</summary>
        {sections.map((title, i) => <button key={i} onClick={(e) => {
          e.currentTarget.closest('details')!.open = false;
          fold(false);
          requestAnimationFrame(() => container.current?.querySelectorAll('h1,h2,h3,h4,h5,h6')[i]?.scrollIntoView({ block: 'start' }));
        }}>{title}</button>)}
      </details>}
      <button onClick={() => fold(!collapsed)}>{collapsed ? '展开回答' : '收起回答'}</button>
    </div>}
    <div ref={container} className="markdown" hidden={collapsed} dir="auto">
      <Markdown remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { trust: false, maxExpand: 500, maxSize: 15 }], rehypeHighlight]}
        skipHtml components={components}>{live ? deferred : text}</Markdown>
    </div>
  </>;
});
