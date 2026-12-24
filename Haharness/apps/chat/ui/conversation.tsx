import { EvidenceList, RunLog } from './execution.js';
import { useCallback, memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MemoryInfo } from './memory.js';
import { Answer, Link } from './answers.js';
import { AttachButton, Materials, payload, type SelectParts, type Draft } from './drafts.js';
import { Brain, Quote, ListPlus } from 'lucide-react';
import { ArrowDown, ArrowUp, Check, CodeXml, Copy, Globe, Lightbulb,
  Pencil, Play, PenLine, RotateCcw, Sparkles, Square } from 'lucide-react';
import type { Annotation, Thread, Message, Action, Material } from '../src/desktop/protocol.js';

const prompts = [
  { name: '辅助写作', Icon: PenLine, prompt: '请帮我润色下面这段文字，让表达更简洁自然。\n\n' },
  { name: '编写代码', Icon: CodeXml, prompt: '请帮我编写一段代码，实现以下功能。\n\n' },
  { name: '头脑风暴', Icon: Lightbulb, prompt: '围绕下面的主题，帮我想出五个不同的创意。\n\n' },
];

type Change = Exclude<Action, { type: 'send' }>;
type Run = (action: Action) => Promise<boolean>;

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState('');
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => setState(''), 1800);
    return () => clearTimeout(timer);
  }, [state]);
  return <>
    <button className="icon" title={state || label} onClick={async () => {
      try {
        await window.chat.copyText(text);
        setState('已复制');
      } catch { setState('复制失败'); }
    }}>{state === '已复制' ? <Check/> : <Copy/>}</button>
    {state === '复制失败' && <small>复制失败，请手动复制</small>}
  </>;
}

type Annotate = (source: string, change: Annotation) => void;
type Detach = (source: string, index: number) => void;

function ContextInfo({ reply }: { reply: Message }) {
  const info = reply.context;
  if (!info) return null;
  const extracted = new Set(info.excerpts.map((e) => e.source));
  const leftOut = info.omitted.filter((id) => !extracted.has(id));
  const jump = (source: string) => document.getElementById(source)?.scrollIntoView({ block: 'start' });
  return <details className="context-info">
    <summary>上下文 · 预计 {info.used.toLocaleString()} / {info.available.toLocaleString()}
      {!!info.omitted.length && ' · ' + info.excerpts.length + ' 轮摘录，' + (info.omitted.length - info.excerpts.length) + ' 轮省略'}
    </summary>
    <div>
      <meter max={info.available} value={info.used}/>
      <span>末次请求 · 输入{info.actual ? '实测 ' + info.actual.toLocaleString() : '用量未返回'} · 输出预留 {info.reserve.toLocaleString()} tokens</span>
      <span>含指令、工具与资料估算 · 文本校准 ×{info.factor.toFixed(2)}
        {!!reply.compressed && ' · 缩减 ' + reply.compressed + ' 条工具结果'}</span>
      {info.decision && <button onClick={() => jump(info.decision!)}>已带入固定决定 ↗</button>}
      {info.plan && <span>已带入上轮计划与进度</span>}
      {info.excerpts.map(({ source, text }) => <button key={source} onClick={() => jump(source)}>原话摘录 ↗　{text}</button>)}
      {!!leftOut.length && <span>未带入的轮次
        {leftOut.map((source, i) => <button key={source} onClick={() => jump(source)}>查看第 {i + 1} 处 ↗</button>)}</span>}
    </div>
  </details>;
}

const Exchange = memo(function Exchange({ user, reply, busy, request, editor, confirm, detach, annotate }: {
  annotate: Annotate;
  editor: React.ReactNode; confirm: React.ReactNode;
  detach: Detach; user: Message; reply: Message; busy: boolean; request: (action: Change) => void;
}) {
  const target = user.id;
  const [deleting, setDeleting] = useState(-1);
  const done = reply.status === 'complete';
  const status = reply.error ?? (reply.status === 'stopped' ? '已停止生成' :
    reply.status === 'interrupted' ? '上次生成已中断' : '');
  return <article id={user.id}>
    {editor ?? <>
      <div className="question" dir="auto">
        {user.materials?.map((part, i) => <details key={i} id={target + '-' + i} className="reference">
          <summary>{part.title} · {part.location ?? part.text.length + ' 字'}</summary>
          {part.message && <button onClick={(e) => {
            const source = document.getElementById(part.message!);
            if (source) source.scrollIntoView({ block: 'center' });
            else e.currentTarget.textContent = '原消息已移除';
          }}>回到原消息</button>}
          {!part.message && !reply.detached && <label className="reuse-control">
            <input type="checkbox" checked={!!part.reusable} disabled={busy} onChange={(e) =>
              annotate(target, { type: 'reuse', index: i, enabled: e.target.checked })}/>
            允许后续在本会话重新发送此片段至 DeepSeek
          </label>}
          {part.imageUrl ? <img alt={part.title} src={part.imageUrl}/> : <pre>{part.text}</pre>}
          {deleting === i ? <div>删除此片段的本地副本？本轮及已有后续回复仍可查看，将不再作为上下文。
            <button onClick={() => setDeleting(-1)}>取消</button>
            <button disabled={busy} onClick={() => { setDeleting(-1); detach(target, i); }}>确认删除</button></div>
            : <button disabled={busy} onClick={() => setDeleting(i)}>删除本地副本</button>}
        </details>)}
        {user.content}</div>
      <div className="question-actions">
        <CopyButton text={user.content} label="复制问题"/>
        <button className="icon" title="编辑消息" disabled={busy}
          onClick={() => request({ type: 'edit', target, question: user.content })}><Pencil/></button>
      </div>
    </>}
    <div className="reply" id={reply.id}>
      <div className="author">Haharness</div>
      {(reply.thinking || reply.totalTokens !== undefined) && <div className="usage">
        {reply.thinking && <span><Brain/>{reply.thinkingConfirmed
          ? reply.status === 'generating' && !reply.content ? '深度思考中' : '深度思考'
          : reply.status === 'generating' ? '正在请求深度思考' : '未确认深度思考'}</span>}
        {reply.totalTokens !== undefined && <span>{reply.totalTokens.toLocaleString()} tokens</span>}
      </div>}
      <RunLog reply={reply}/>
      <Answer text={reply.content} live={reply.status === 'generating'}/>
      {reply.detached ? <small className="omitted">资料已删除，此轮已退出上下文。</small> :
        !!user.materials?.length && <div className="source-links">
          <small>本轮资料</small>
          {user.materials.map((m, i) => <button key={i} onClick={() => {
            const el = document.getElementById(target + '-' + i) as HTMLDetailsElement | null;
            if (el) { el.open = true; el.scrollIntoView({ block: 'center' }); }
          }}>资料{i + 1} · {m.title} {m.location} ↗</button>)}
        </div>}
      {!reply.detached && !!reply.reused?.length && <div className="source-links"><small>已重新附带</small>
        {reply.reused.map((m, i) => <button key={i} onClick={() => {
          const el = document.getElementById(m.source + '-' + m.index) as HTMLDetailsElement | null;
          if (el) { el.open = true; el.scrollIntoView({ block: 'center' }); }
        }}>资料{(user.materials?.length ?? 0) + i + 1} · {m.title} {m.location} ↗</button>)}
      </div>}
      <MemoryInfo reply={reply}/>
      <EvidenceList reply={reply}/>
      <ContextInfo reply={reply}/>
      {!!reply.pages?.length && <details className="tool-log">
        <summary>网页来源 · {reply.pages.length}</summary>
        {reply.pages.map((p) => <div key={p.url} className="tool-source">
          <Globe/><div><Link url={p.url}>{p.title}</Link><br/>{p.url}</div>
          <CopyButton label="复制网址" text={p.url}/>
        </div>)}
      </details>}
      {!reply.context && !!reply.omitted && <small className="omitted">本次未带入 {reply.omitted} 轮历史，本地记录仍保留</small>}
      {reply.status === 'generating' ? <span className="pulse" role="status" aria-label="正在生成"/> :
        confirm ?? <div className="reply-actions">
          {reply.content && <CopyButton text={reply.content} label="复制回复"/>}
          {!done && <span className={reply.status === 'error' ? 'error' : ''}>{status}</span>}
          {!done && !reply.detached && reply.content && <button className="refill" disabled={busy}
            onClick={() => request({ type: 'continue', target })}><Play/>继续生成</button>}
          {reply.status === 'error' ?
            <button className="refill" disabled={busy} onClick={() => request({ type: 'retry', target })}>
              <RotateCcw/>重试</button> :
            <button className={done ? 'icon' : 'refill'} title="重新生成" disabled={busy}
              onClick={() => request({ type: 'regenerate', target })}><RotateCcw/>{!done && '重新生成'}</button>}
        </div>}
    </div>
  </article>;
});

const labels = { edit: '发送', regenerate: '重新生成', continue: '继续生成', retry: '重试' };

function InlineAction({ action, count, cancel, run }: {
  action: Change; count: number; cancel: () => void; run: Run;
}) {
  const editing = action.type === 'edit';
  const [value, change] = useState(editing ? action.question : '');
  const input = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, [value]);
  useLayoutEffect(() => {
    const el = input.current;
    if (el) {
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    } else form.current?.querySelector('button')?.focus({ preventScroll: true });
    form.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return <form ref={form} className="inline-action"
    onKeyDown={(e) => {
      if (e.key === 'Escape' && !e.nativeEvent.isComposing) cancel();
    }}
    onSubmit={(e) => {
      e.preventDefault();
      cancel();
      void run(editing ? { ...action, question: value.trim() } : action);
    }}>
    {editing && <textarea ref={input} value={value} maxLength={100000} aria-label="编辑问题"
      dir="auto" rows={1} onChange={(e) => change(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          if (value.trim() && value.trim() !== action.question) form.current?.requestSubmit();
        }
      }}/>}
    <div className="inline-controls">
      {count > 0 && <small>将移除后续 {count} 轮对话，无法撤销</small>}
      <button type="button" onClick={cancel}>取消</button>
      <button type="submit" disabled={editing && (!value.trim() || value.trim() === action.question)}>
        {labels[action.type]}</button>
    </div>
  </form>;
}

export function Transcript({ thread, run, quote, detach, annotate }: { annotate: Annotate; detach: Detach; thread: Thread; run: Run; quote: (part: Material) => void }) {
  const [selected, selection] = useState<Material>();
  useEffect(() => {
    const clear = () => { if (document.getSelection()?.isCollapsed) selection(undefined); };
    document.addEventListener('selectionchange', clear);
    return () => document.removeEventListener('selectionchange', clear);
  }, []);
  const viewport = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);
  const [pending, setPending] = useState<Change>();
  const messages = thread.messages;
  const busy = messages.at(-1)?.status === 'generating';
  const lastUser = messages.at(-2)?.id;
  useEffect(() => { if (busy) { setPending(undefined); setPinned(true); } }, [busy]);
  const request = useCallback((action: Change) => {
    if (action.type === 'edit' || action.target !== lastUser) setPending(action);
    else void run(action);
  }, [lastUser, run]);
  function bottom() {
    const el = viewport.current;
    if (el) el.scrollTop = el.scrollHeight;
  }
  useLayoutEffect(() => {
    if (!pinned) return;
    bottom();
    const column = viewport.current?.firstElementChild;
    if (!column) return;
    const observer = new ResizeObserver(bottom);
    observer.observe(column);
    return () => observer.disconnect();
  }, [pinned]);
  return <div className="transcript">
    <div className="viewport" ref={viewport} onMouseUp={() => {
      const range = window.getSelection();
      const container = (node?: Node | null) =>
        (node instanceof Element ? node : node?.parentElement)?.closest('.markdown, .question');
      const start = container(range?.anchorNode);
      const end = container(range?.focusNode);
      const text = range?.toString().trim();
      const message = start?.closest<HTMLElement>('.reply, article')?.id;
      selection(text && message && start === end ? {
        title: start?.classList.contains('question') ? '引用提问' : '引用回答', text, message,
      } : undefined);
    }} onScroll={({ currentTarget: el }) =>
      setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < 64)}>
      <div className="column">
        {messages.map((user, i) => {
          if (user.role !== 'user') return null;
          const form = pending?.target !== user.id ? null :
            <InlineAction action={pending} run={run} cancel={() => setPending(undefined)}
              count={(messages.length - i - 2) / 2}/>;
          return <Exchange annotate={annotate} detach={detach} key={user.id} user={user} reply={messages[i + 1]!}
            busy={busy || !!pending} request={request}
            editor={pending?.type === 'edit' ? form : null}
            confirm={pending?.type !== 'edit' ? form : null}/>;
        })}
      </div>
    </div>
    {selected && <div className="quote-selection" onMouseDown={(e) => e.preventDefault()}>
      <button onClick={() => {
      quote(selected); selection(undefined); window.getSelection()?.removeAllRanges();
    }}><Quote/>引用选中内容</button>
      <button disabled={busy || selected.text.length > 1200} title="替换当前决定，仅在本会话优先保留" onClick={() => {
        annotate(selected.message!, { type: 'decision', text: selected.text });
        selection(undefined); window.getSelection()?.removeAllRanges();
      }}>固定为当前决定</button>
    </div>}
    {!pinned && <button className="jump icon" title="回到底部" onClick={bottom}><ArrowDown/></button>}
  </div>;
}

export function Composer({ shared, options, draft, change, submit, generating, ready, input, empty, web, toggleWeb,
  add, remove, select, think, last, queued, enqueue, withdraw }: {
  shared: number; options: (values: Pick<Draft, 'once' | 'skipFiles'>) => void;
  web: boolean; toggleWeb: () => void;
  draft: Draft; change: (text: string) => void; submit: () => void;
  generating: boolean; ready: boolean; empty: boolean;
  input: React.RefObject<HTMLTextAreaElement | null>;
  select: SelectParts; add: (files: File[]) => void; remove: (key: string) => void;
  think: () => void; last: string; queued: boolean; enqueue: () => void; withdraw: () => void;
}) {
  const { text: value, parts, thinking } = draft;
  const { selected, issue, size, images } = payload(draft);
  const files = parts.some((p) => !p.message);
  const invalid = !!issue || parts.some((p) => !!p.issue) || !value.trim() || !ready;
  const [dragging, drag] = useState(false);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, [value, input]);

  return <div className="column write-area">
    <div className={'composer' + (dragging ? ' dragging' : '')}
      onDragOver={(e) => { e.preventDefault(); if (!queued) drag(true); }}
      onDragLeave={(e) => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) drag(false); }}
      onDrop={(e) => { e.preventDefault(); drag(false); if (!queued) add(Array.from(e.dataTransfer.files)); }}>
      {!!parts.length && <Materials parts={parts} selected={selected} select={select} {...(!queued && { remove })}/>}
      {!!parts.length && <small className={issue ? 'error' : 'file-hint'}>
        {issue || (parts.some((p) => p.issue) ? '本地预览，未发送。' :
          '将发送 ' + size.toLocaleString() + ' 字' + (images ? '及 ' + images + ' 张图' : '') +
          ' 至 DeepSeek。选中内容保存在本对话，可逐项删除。' + (files ? '本轮关闭联网与记忆写入。' : ''))}
      </small>}
      {(files || shared > 0) && <div className="file-policy">
        {files && <label>新文件<select aria-label="新文件使用范围" disabled={queued} value={draft.once ? 'once' : 'thread'}
          onChange={(e) => options({ once: e.target.value === 'once' })}>
          <option value="thread">本会话可复用</option><option value="once">仅本轮</option>
        </select></label>}
        {shared > 0 && <label><input type="checkbox" checked={!draft.skipFiles && !web} disabled={queued || web}
          onChange={(e) => options({ skipFiles: !e.target.checked })}/>可用会话资料 · {shared} 段</label>}
        <small>{web ? '联网时不附带旧文件' : (files && !draft.once || shared && !draft.skipFiles) ?
          '追问时可能重发至 DeepSeek，附带文件时关闭联网和记忆写入' : '仅保留原问答文字供后续参考'}</small>
      </div>}
      <textarea ref={input} rows={1} maxLength={100000} value={value} aria-label="消息" readOnly={queued}
        onPaste={(e) => { if (e.clipboardData.files.length) {
          e.preventDefault(); if (!queued) add(Array.from(e.clipboardData.files));
        } }}
        onChange={(e) => change(e.target.value)}
        placeholder={generating ? '继续写下一条，完成后可发送…' : empty ? '给 Haharness 发送消息' : '继续对话…'}
        onKeyDown={(event) => {
          if (queued) return;
          if (event.key === 'ArrowUp' && !value && last && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault(); change(last); return;
          }
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (!generating && !invalid) submit();
        }}/>
      <div className="tools">
        <AttachButton add={add} disabled={queued}/>
        <span className="model"><Sparkles/>DeepSeek Flash</span>
        <button className="web-option think-option" aria-pressed={!!thinking} disabled={queued}
          title="本次发送使用深度思考，可能增加用量和等待时间" onClick={think}><Brain/>深度思考</button>
        <button className="web-option" aria-pressed={web && !files} disabled={generating || queued || files}
          title={files ? "带文件时关闭联网" : "仅本次发送可搜索和阅读网页，可能额外计费"} onClick={toggleWeb}><Globe/>联网</button>
        {generating && !invalid && !queued && <button className="icon" title="本轮成功后自动发送" onClick={enqueue}><ListPlus/></button>}
        <button className="send" disabled={!ready || (!generating && invalid) || (queued && !generating)}
          title={generating ? '停止生成' : '发送消息 (Enter)'} onClick={submit}>
          {generating ? <Square fill="currentColor" size={13}/> : <ArrowUp size={21}/>}
        </button>
      </div>
    </div>
    {queued && <div className="queued">已排队 · 本轮成功后自动发送<button onClick={withdraw}>撤回到草稿</button></div>}
    {web && !files && <small className="web-hint">仅本次发送允许 DeepSeek 搜索和阅读链接。查询词可能来自上下文，会额外产生 API 用量。</small>}
    {empty && <div className="prompts">{prompts.map(({ Icon, name, prompt }) =>
      <button key={name} onClick={() => { change(prompt); input.current?.focus(); }}>
        <Icon/>{name}
      </button>)}</div>}
  </div>;
}
