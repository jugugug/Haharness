import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowDown, ArrowUp, Check, CodeXml, Copy, Lightbulb, PenLine, RotateCcw, Sparkles, Square } from 'lucide-react';
import type { Thread, Turn } from '../src/desktop/protocol.js';

const prompts = [
  { name: '辅助写作', Icon: PenLine, prompt: '请帮我润色下面这段文字，让表达更简洁自然。\n\n' },
  { name: '编写代码', Icon: CodeXml, prompt: '请帮我编写一段代码，实现以下功能。\n\n' },
  { name: '头脑风暴', Icon: Lightbulb, prompt: '围绕下面的主题，帮我想出五个不同的创意。\n\n' },
];

const Exchange = memo(function Exchange({ turn, refill }: {
  turn: Turn; refill: (text: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(turn.answer);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopyFailed(true);
    }
  }

  return <article>
    <div className="question" dir="auto">{turn.question}</div>
    <div className="reply">
      <div className="author">Haharness</div>
      <div className="markdown" dir="auto">
        <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ children, href }) => <span className="link-text">{children}{href && ' (' + href + ')'}</span>,
        }}>{turn.answer}</Markdown>
      </div>
      {turn.status === 'generating' ? <span className="pulse" role="status" aria-label="正在生成"/> :
        <div className="reply-actions">
          {turn.answer && <button className="icon" title={copied ? '已复制' : '复制回复'} onClick={copy}>
            {copied ? <Check/> : <Copy/>}
          </button>}
          {copyFailed && <small>复制失败，请手动复制</small>}
          {turn.status !== 'complete' && <>
            <span className={turn.error ? 'error' : ''}>{turn.error ?? '已停止生成'}</span>
            <button className="refill" onClick={() => refill(turn.question)}><RotateCcw/>重新编辑</button>
          </>}
        </div>}
    </div>
  </article>;
});

export function Transcript({ thread, refill }: { thread: Thread; refill: (text: string) => void }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);
  function bottom() {
    const el = viewport.current;
    if (el) el.scrollTop = el.scrollHeight;
  }
  useLayoutEffect(() => {
    if (pinned) bottom();
  }, [thread.turns, pinned]);
  return <div className="transcript">
    <div className="viewport" ref={viewport} onScroll={({ currentTarget: el }) =>
      setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < 64)}>
      <div className="column">
        {thread.turns.map((turn, index) => <Exchange key={index} turn={turn} refill={refill}/>)}
      </div>
    </div>
    {!pinned && <button className="jump icon" title="回到底部" onClick={bottom}><ArrowDown/></button>}
  </div>;
}

export function Composer({ value, change, submit, generating, ready, input, empty }: {
  value: string; change: (text: string) => void; submit: () => void;
  generating: boolean; ready: boolean; empty: boolean;
  input: React.RefObject<HTMLTextAreaElement | null>;
}) {
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, [value, input]);

  return <div className="column write-area">
    <div className="composer">
      <textarea ref={input} rows={1} maxLength={100000} value={value} aria-label="消息"
        onChange={(e) => change(e.target.value)}
        placeholder={empty ? '给 Haharness 发送消息' : '继续对话…'}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (!generating && ready && value.trim()) submit();
        }}/>
      <div className="tools">
        <span className="model"><Sparkles/>DeepSeek Flash</span>
        <button className="send" disabled={!ready || (!generating && !value.trim())}
          title={generating ? '停止生成' : '发送消息 (Enter)'} onClick={submit}>
          {generating ? <Square fill="currentColor" size={13}/> : <ArrowUp size={21}/>}
        </button>
      </div>
    </div>
    {empty && <div className="prompts">{prompts.map(({ Icon, name, prompt }) =>
      <button key={name} onClick={() => { change(prompt); input.current?.focus(); }}>
        <Icon/>{name}
      </button>)}</div>}
  </div>;
}
