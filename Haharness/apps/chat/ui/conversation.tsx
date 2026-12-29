import { Fragment, useCallback, useContext, useMemo, memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MemoryNavigation, Source } from './memory.js';
import { Body, Link, useAnswer, type InlineCitation, type Locate } from './answers.js';
import { Prompt, Question } from './mentions.js';
import { defaultModelId, draftEffort, draftModel, Materials, payload, type SelectParts, type Draft, type DraftMention } from './drafts.js';
import { ModelEffortPicker } from './model-picker.js';
import { SpeakControls, VoiceInputPanel } from './voice.js';
import { ArrowDown, ArrowUp, Check, Copy, FileText, Globe, ListPlus,
  Mic, Pencil, Play, Plus, Quote, RotateCcw, Square } from 'lucide-react';
import {
  publicUrl,
  revisionsOf,
  type Annotation,
  type DeepSeekModelId,
  type Thread,
  type Message,
  type Action,
  type Material,
  type ModelOption,
  type ReasoningEffort,
  type Reference,
  type Revision,
  type Segment,
} from '../src/desktop/protocol.js';

const effortLabels: Record<ReasoningEffort, string> = {
  off: '关闭',
  low: '低',
  high: '高',
  max: '最高',
};

function modelShortLabel(id?: string): string {
  if (id === 'deepseek-v4-pro') return 'DeepSeek Pro';
  if (id === 'deepseek-flash') return 'DeepSeek Flash';
  return id || 'DeepSeek Flash';
}

type Change = Exclude<Action, { type: 'send' }>;
type Run = (action: Action) => Promise<boolean>;

export interface QueuedItem {
  replyId: string;
  runId: string;
  draft: Draft;
  web: boolean;
  state: 'queued' | 'held';
  reason?: string;
}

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
    {state === '复制失败' && <small className="action-feedback error" role="alert">复制失败，请手动复制</small>}
  </>;
}

type ReplySourceItem =
  | { kind: 'web'; key: string; url: string; title: string }
  | { kind: 'file'; key: string; domId: string; title: string; location?: string | undefined; open: () => void }
  | { kind: 'history'; key: string; ref: Reference; title: string };

function openAttachmentElement(domId: string) {
  const el = document.getElementById(domId);
  if (!el) return;
  if (el instanceof HTMLDetailsElement) el.open = true;
  else {
    const details = el.querySelector<HTMLDetailsElement>('details');
    if (details) details.open = true;
  }
  el.scrollIntoView({ block: 'center' });
}

function useReplySources(user: Message, reply: Message) {
  const nav = useContext(MemoryNavigation)!;
  return useMemo(() => {
    const revisions = revisionsOf(reply);
    const citations = new Map<string, InlineCitation>();
    const cited: ReplySourceItem[] = [];
    const seen = new Set<string>();
    let badgeSeq = 0;

    const visible = reply.content.replace(/```[\s\S]*?```|`[^`]*`/g, '');
    const citedMaterialNums = new Set(Array.from(visible.matchAll(/【资料(\d+)】/g), (m) => Number(m[1])));

    const allMaterials: { domId: string; title: string; location?: string | undefined }[] = [
      ...(user.materials ?? []).map((m, i) => ({ domId: `${user.id}-${i}`, title: m.title, location: m.location })),
      ...revisions.flatMap((rev) =>
        (rev.materials ?? []).map((m, i) => ({ domId: `${user.id}-${rev.id}-${i}`, title: m.title, location: m.location }))),
      ...(reply.reused ?? []).map((m) => ({
        domId: m.revision ? `${m.source}-${m.revision}-${m.index}` : `${m.source}-${m.index}`,
        title: m.title,
        location: m.location,
      })),
    ];

    allMaterials.forEach((m, idx) => {
      const num = idx + 1;
      const key = `资料${num}`;
      if (reply.detached) {
        citations.set(key, { key });
        return;
      }
      const open = () => openAttachmentElement(m.domId);
      if (citedMaterialNums.has(num)) {
        const badge = ++badgeSeq;
        const label = m.location ? `查看文件：${m.title} · ${m.location}` : `查看文件：${m.title}`;
        citations.set(key, { key, badge, label, onOpen: open });
        if (!seen.has('file:' + m.domId)) {
          seen.add('file:' + m.domId);
          cited.push({ kind: 'file', key: 'file:' + m.domId, domId: m.domId, title: m.title, location: m.location, open });
        }
      } else {
        citations.set(key, { key });
      }
    });

    const locatableRef = (ref?: Reference) => {
      if (!ref) return undefined;
      const thread = nav.threads.find((t) => t.id === ref.thread);
      const msg = thread?.messages.find((m) => m.id === ref.message);
      if (!thread || !msg) return undefined;
      if (ref.updated !== undefined && msg.updated !== ref.updated) return undefined;
      return thread;
    };

    for (const ev of reply.evidence ?? []) {
      if (ev.kind === 'note') {
        if (ev.ref) citations.set(ev.ref, { key: ev.ref });
        continue;
      }
      if (ev.kind === 'history') {
        const ref = reply.references?.find((r) => r.message === ev.id);
        const thread = locatableRef(ref);
        if (ev.cited && ref && thread) {
          const badge = ev.ref ? ++badgeSeq : undefined;
          if (ev.ref) {
            citations.set(ev.ref, {
              key: ev.ref,
              badge,
              label: `查看历史来源：${thread.title}`,
              onOpen: () => nav.visit(ref),
            });
          }
          if (!seen.has('history:' + ref.message)) {
            seen.add('history:' + ref.message);
            cited.push({ kind: 'history', key: 'history:' + ref.message, ref, title: thread.title });
          }
        } else if (ev.ref) {
          citations.set(ev.ref, { key: ev.ref });
        }
      }
    }

    const pageByUrl = new Map<string, { url: string; title: string }>();
    for (const p of reply.pages ?? []) {
      const normalized = publicUrl(p.url);
      if (normalized && !pageByUrl.has(normalized)) {
        pageByUrl.set(normalized, { url: normalized, title: p.title || normalized });
      }
    }
    const pushWeb = (target: ReplySourceItem[], rawUrl: string, fallbackTitle?: string) => {
      const normalized = publicUrl(rawUrl);
      if (!normalized || seen.has('web:' + normalized)) return;
      seen.add('web:' + normalized);
      const matched = pageByUrl.get(normalized);
      target.push({
        kind: 'web',
        key: 'web:' + normalized,
        url: normalized,
        title: matched?.title || fallbackTitle || new URL(normalized).host,
      });
    };

    const webEvidence = (reply.evidence ?? []).filter((e) => e.kind === 'web');
    if (webEvidence.length > 0) {
      for (const ev of webEvidence) {
        if (ev.cited) pushWeb(cited, ev.id);
      }
    } else if (pageByUrl.size > 0) {
      const linkedUrls = new Set(Array.from(visible.matchAll(/\]\((https?:\/\/[^\s)]+)\)/gi), (m) => publicUrl(m[1]!)));
      for (const [url, info] of pageByUrl) {
        if (linkedUrls.has(url) || linkedUrls.has(url.split('#')[0]!)) {
          pushWeb(cited, url, info.title);
        }
      }
    }

    let referenceOnly = false;
    let sources = cited;
    if (cited.length === 0 && reply.status !== 'generating') {
      const fallback: ReplySourceItem[] = [];
      const readWeb = webEvidence.filter((e) => e.read);
      if (readWeb.length > 0) {
        for (const ev of readWeb) pushWeb(fallback, ev.id);
      } else if (pageByUrl.size > 0) {
        for (const [url, info] of pageByUrl) pushWeb(fallback, url, info.title);
      }
      if (fallback.length > 0) {
        sources = fallback;
        referenceOnly = true;
      }
    }

    return { citations, sources, referenceOnly };
  }, [user, reply, nav]);
}

function SourcesPanel({ sources, referenceOnly }: { sources: readonly ReplySourceItem[]; referenceOnly: boolean }) {
  if (!sources.length) return null;
  return <details className="sources-panel">
    <summary>{referenceOnly ? `参考网页 · ${sources.length}` : `来源 · ${sources.length}`}</summary>
    {referenceOnly && <small className="sources-note">本次查阅的网页，未在正文中直接标注引用</small>}
    <div className="sources-list">
      {sources.map((item) => {
        if (item.kind === 'web') {
          let host = item.url;
          try { host = new URL(item.url).host; } catch { /* ignore */ }
          return <div key={item.key} className="source-row web">
            <Globe/>
            <div className="source-row-body">
              <Link url={item.url}>{item.title}</Link>
              <small title={item.url}>{host}</small>
            </div>
            <CopyButton label="复制网址" text={item.url}/>
          </div>;
        }
        if (item.kind === 'file') {
          return <div key={item.key} className="source-row file">
            <button type="button" className="source-jump" onClick={item.open}>
              <FileText/>
              <span>{item.title}{item.location ? ' · ' + item.location : ''}</span>
            </button>
          </div>;
        }
        return <div key={item.key} className="source-row history">
          <Source source={item.ref}/>
        </div>;
      })}
    </div>
  </details>;
}

type Annotate = (source: string, change: Annotation) => void;
type Detach = (source: string, index: number, revision?: string) => void;

function MaterialList({ materials, idPrefix, target, revision, detached, busy, annotate, detach }: {
  materials?: Material[] | undefined;
  idPrefix: string;
  target: string;
  revision?: string | undefined;
  detached?: boolean | undefined;
  busy: boolean;
  annotate: Annotate;
  detach: Detach;
}) {
  const [deleting, setDeleting] = useState(-1);
  if (!materials?.length) return null;
  return <>{materials.map((part, i) => <details key={i} id={idPrefix + '-' + i} className="reference">
    <summary>{part.title} · {part.location ?? part.text.length + ' 字'}</summary>
    {part.message && <button onClick={(e) => {
      const source = document.getElementById(part.message!);
      if (source) source.scrollIntoView({ block: 'center' });
      else e.currentTarget.textContent = '原消息已移除';
    }}>回到原消息</button>}
    {!part.message && !detached && <label className="reuse-control">
      <input type="checkbox" checked={!!part.reusable} disabled={busy} onChange={(e) =>
        annotate(target, { type: 'reuse', index: i, enabled: e.target.checked, ...(revision && { revision }) })}/>
      允许后续在本会话重新发送此片段至 DeepSeek
    </label>}
    {part.imageUrl ? <img alt={part.title} src={part.imageUrl}/> : <pre>{part.text}</pre>}
    {deleting === i ? <div>删除此片段的本地副本？本轮及已有后续回复仍可查看，将不再作为上下文。
      <button onClick={() => setDeleting(-1)}>取消</button>
      <button disabled={busy} onClick={() => { setDeleting(-1); detach(target, i, revision); }}>确认删除</button></div>
      : <button disabled={busy} onClick={() => setDeleting(i)}>删除本地副本</button>}
  </details>)}</>;
}

const Exchange = memo(function Exchange({ user, reply, busy, hasDraft, request, editor, confirm, detach, annotate, locate, recoverRollback, dismissRollback }: {
  locate: Locate;
  annotate: Annotate;
  editor: React.ReactNode; confirm: React.ReactNode;
  detach: Detach; user: Message; reply: Message; busy: boolean; hasDraft: boolean; request: (action: Change) => void;
  recoverRollback: (replyId: string, rev: Revision) => void;
  dismissRollback: (replyId: string, revId: string) => void;
}) {
  const target = user.id;
  const done = reply.status === 'complete';
  const revisions = revisionsOf(reply);
  const { citations, sources, referenceOnly } = useReplySources(user, reply);
  const answer = useAnswer(reply.content, reply.status === 'generating', locate, citations);
  const status = reply.error ?? (reply.status === 'stopped' ? '已停止生成' :
    reply.status === 'interrupted' ? '上次生成已中断' :
    reply.status === 'truncated' ? '回答因长度上限中断' : '');
  const hasCommittedMemory = !done && reply.status !== 'generating' && !!reply.memoryChanges?.length;
  return <article id={user.id}>
    {editor ?? <div className="question-block">
      <div className="question" dir="auto">
        <MaterialList materials={user.materials} idPrefix={target} target={target}
          detached={reply.detached} busy={busy} annotate={annotate} detach={detach}/>
        <Question user={user}/>
      </div>
      <div className="question-actions">
        <CopyButton text={user.content} label="复制问题"/>
        <button className="icon" title="编辑消息" disabled={busy}
          onClick={() => request({ type: 'edit', target, question: user.content })}><Pencil/></button>
      </div>
    </div>}
    {revisions.map((rev, revIdx) => {
      const submitted = rev.submitted ?? (revIdx < (reply.run?.applied ?? revisions.length));
      const notSubmitted = !submitted && reply.status !== 'generating';
      return <Fragment key={rev.id}>
        {rev.before?.trim() && <div className="reply revision-draft" data-source={reply.id} role="group" aria-label="Haharness">
          <div className="markdown" dir="auto"><Body text={rev.before}/></div>
        </div>}
        <div className="question-block revision-user" id={rev.id} data-source={reply.id}>
          <div className="question" dir="auto">
            <MaterialList materials={rev.materials} idPrefix={`${target}-${rev.id}`} target={target}
              revision={rev.id} detached={reply.detached} busy={busy} annotate={annotate} detach={detach}/>
            <Question user={{ content: rev.text, mentions: rev.mentions, choices: rev.choices }}/>
          </div>
          <div className={'question-actions' + (notSubmitted ? ' visible' : '')}>
            {notSubmitted && <small className="revision-note">未提交</small>}
            <CopyButton text={rev.text} label="复制问题"/>
          </div>
        </div>
      </Fragment>;
    })}
    <div className="reply" id={reply.id} role="group" aria-label="Haharness">
      {answer.content}
      {reply.detached && <small className="omitted">资料已删除，此轮已退出上下文。</small>}
      {reply.status !== 'generating' && <SourcesPanel sources={sources} referenceOnly={referenceOnly}/>}
      {hasCommittedMemory && <small className="reply-effect">已生效的记忆变更已保留，重试不会重复写入。</small>}
      {reply.status === 'generating' ? <span className="pulse" role="status" aria-label="正在生成"/> :
        confirm ?? <div className="reply-actions">
          {reply.content && <CopyButton text={reply.content} label="复制回复"/>}
          {reply.content && <SpeakControls text={reply.content} disabled={busy}/>}
          {done ? (
            <button className="icon" title="重新生成" disabled={busy}
              onClick={() => request({ type: 'regenerate', target })}><RotateCcw/></button>
          ) : <>
            <span className={reply.status === 'error' ? 'error' : ''}>{status}</span>
            {!reply.detached && reply.content && <button className="refill" disabled={busy}
              onClick={() => request({ type: 'continue', target })}><Play/>继续生成</button>}
            {!reply.detached && (reply.run?.phase === 'limited' || reply.actions?.some(a => a.status === 'success')) &&
              <button className="refill" disabled={busy} onClick={() => request({ type: 'resume', target })}>
                <Play/>继续任务</button>}
            {reply.status === 'error' ?
              <button className="refill" disabled={busy} onClick={() => request({ type: 'retry', target })}>
                <RotateCcw/>{reply.actions?.length ? '重新执行' : '重试'}</button> :
              <button className="refill" title="重新生成" disabled={busy}
                onClick={() => request({ type: 'regenerate', target })}><RotateCcw/>重新生成</button>}
          </>}
          {answer.toggle}
        </div>}
    </div>
    {!!reply.rolledBackRevisions?.length && <div className="rollback-recovered" role="region" aria-label="未完成的重新生成追加">
      <div className="rollback-head">
        <strong>未完成的重新生成追加</strong>
        <small>原回答已保留，以下追加内容未并入历史，也不会自动发送</small>
      </div>
      {reply.rolledBackRevisions.map((rev) => <div key={rev.id} className="rollback-item">
        <div className="rollback-meta">
          <span className="rollback-badge">{rev.submitted ? '已提交给中断的重新生成' : '未提交'}</span>
          {!!rev.materials?.length && <small>{rev.materials.length} 份资料</small>}
        </div>
        <p className="rollback-text">{rev.text}</p>
        {!!rev.materials?.length && <div className="rollback-materials">
          {rev.materials.map((part, idx) => <details key={idx} className="rollback-material">
            <summary>{part.title}{part.location ? ' · ' + part.location : ''}</summary>
            {part.imageUrl ? <img alt={part.title} src={part.imageUrl}/> : <pre>{part.text}</pre>}
          </details>)}
        </div>}
        <div className="rollback-actions">
          <CopyButton text={rev.text} label="复制追加内容"/>
          <button type="button" disabled={busy || hasDraft}
            title={hasDraft ? '请先清空或发送当前输入框中的草稿' : '将这条追加移入输入框'}
            onClick={() => recoverRollback(reply.id, rev)}>移入草稿</button>
          <button type="button" disabled={busy}
            onClick={() => dismissRollback(reply.id, rev.id)}>移除</button>
        </div>
      </div>)}
    </div>}
  </article>;
});

const labels = { edit: '发送', regenerate: '重新生成', continue: '继续生成', resume: '继续任务', retry: '重试' };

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

const nearBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 64;

export function Transcript({ thread, run, quote, detach, annotate, hasDraft, recoverRollback, dismissRollback }: {
  annotate: Annotate; detach: Detach; thread: Thread; run: Run; quote: (part: Material) => void;
  hasDraft: boolean;
  recoverRollback: (replyId: string, rev: Revision) => void;
  dismissRollback: (replyId: string, revId: string) => void;
}) {
  const [selected, selection] = useState<Material>();
  useEffect(() => {
    const clear = () => { if (document.getSelection()?.isCollapsed) selection(undefined); };
    document.addEventListener('selectionchange', clear);
    return () => document.removeEventListener('selectionchange', clear);
  }, []);
  const viewport = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);
  // 展开长文会改变正文高度。先暂停自动跟随，等正文可见再定位到所选章节。
  const locate = useCallback<Locate>((target) => {
    setPinned(false);
    requestAnimationFrame(() => {
      const el = viewport.current;
      if (!el) return;
      target()?.scrollIntoView({ block: 'start' });
      setPinned(nearBottom(el));
    });
  }, []);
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
    const el = viewport.current;
    if (!el?.firstElementChild) return;
    const observer = new ResizeObserver(bottom);
    observer.observe(el.firstElementChild);
    observer.observe(el);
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
      const message = start?.closest<HTMLElement>('[data-source]')?.dataset.source
        ?? start?.closest<HTMLElement>('.reply[id], article[id]')?.id;
      selection(text && message && start === end ? {
        title: start?.classList.contains('question') ? '引用提问' : '引用回答', text, message,
      } : undefined);
    }} onScroll={({ currentTarget: el }) => setPinned(nearBottom(el))}>
      <div className="column">
        {messages.map((user, i) => {
          if (user.role !== 'user') return null;
          const form = pending?.target !== user.id ? null :
            <InlineAction action={pending} run={run} cancel={() => setPending(undefined)}
              count={(messages.length - i - 2) / 2}/>;
          return <Exchange annotate={annotate} detach={detach} key={user.id} user={user} reply={messages[i + 1]!}
            busy={busy || !!pending} hasDraft={hasDraft} request={request} locate={locate}
            recoverRollback={recoverRollback} dismissRollback={dismissRollback}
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

export function QueueCard({ item, hasDraft, modelOptions, changeModel, changeEffort, withdraw, discard }: {
  item: QueuedItem;
  hasDraft: boolean;
  modelOptions: readonly ModelOption[];
  changeModel: (model: DeepSeekModelId) => void;
  changeEffort: (effort: ReasoningEffort) => void;
  withdraw: () => void;
  discard: () => void;
}) {
  const { draft, web, state, reason } = item;
  const queuedModel = draftModel(draft);
  const queuedEffort = draftEffort(draft);
  const partsCount = draft.parts.length;
  const mentions = draft.mentions?.map((m) => '@' + m.choice.title) ?? [];
  const meta = [
    modelShortLabel(queuedModel),
    queuedEffort !== 'off' && `思考:${effortLabels[queuedEffort]}`,
    draft.assistVision && 'Flash辅助识图',
    web && '联网',
    partsCount > 0 && `${partsCount} 份资料`,
    ...mentions,
  ].filter(Boolean).join(' · ');
  return <div className={'column queue-card' + (state === 'held' ? ' held' : '')} role="region" aria-label="排队消息">
    <div className="queue-main">
      <span className="queue-status">
        <strong>{state === 'queued' ? '已排队' : '已保留待发'}</strong>
        <span>{state === 'queued' ? '本轮成功后自动发送' : (reason ?? '原任务未完成，未自动发送')}</span>
        {meta && <small className="queue-meta">{meta}</small>}
      </span>
      <p className="queue-preview" title={draft.text}>{draft.text}</p>
    </div>
    <div className="queue-actions">
      <ModelEffortPicker
        compact
        model={queuedModel}
        effort={queuedEffort}
        modelOptions={modelOptions}
        ariaLabel="排队消息模型与思考设置"
        title="仅用于这条排队消息，不影响当前任务"
        onChangeModel={changeModel}
        onChangeEffort={changeEffort}
      />
      {state === 'queued' ? (
        <button type="button" onClick={withdraw}>撤回到草稿</button>
      ) : <>
        <button type="button" disabled={hasDraft}
          title={hasDraft ? '请先清空或发送当前输入框中的草稿' : '将待发消息移回输入框'}
          onClick={withdraw}>移入草稿</button>
        <button type="button" onClick={discard}>移除</button>
      </>}
    </div>
  </div>;
}

export function Composer({ shared, sharedImages = 0, sendSeq = 0, appendTranscript, options, draft, change, submit, stop, generating, runningModel, runningThinking, runningEffort, runningSkipFiles, ready, input, empty, web, toggleWeb,
  add, remove, select, applyOcr, addQuote, modelOptions, changeModel, changeEffort, last, hasQueued, enqueue, submitError, submitting }: {
  shared: number; sharedImages?: number | undefined; sendSeq?: number | undefined;
  appendTranscript?: ((spoken: string) => void) | undefined;
  options: (values: Pick<Draft, 'once' | 'skipFiles' | 'assistVision'>) => void;
  web: boolean; toggleWeb: () => void;
  draft: Draft; change: (text: string, mentions: DraftMention[]) => void;
  submit: () => void; stop: () => void;
  generating: boolean; runningModel?: DeepSeekModelId | undefined; runningThinking?: boolean | undefined; runningEffort?: ReasoningEffort | undefined; runningSkipFiles?: boolean | undefined; ready: boolean; empty: boolean;
  input: React.RefObject<HTMLDivElement | null>;
  select: SelectParts; add: (files: File[]) => void; remove: (key: string) => void;
  applyOcr?: ((key: string, segments: Segment[]) => void) | undefined;
  addQuote?: ((material: Material) => void) | undefined;
  modelOptions: readonly ModelOption[];
  changeModel: (model: DeepSeekModelId) => void;
  changeEffort: (effort: ReasoningEffort) => void;
  last: string; hasQueued: boolean; enqueue: () => void;
  submitError?: string | undefined; submitting?: boolean | undefined;
}) {
  const { text: value, parts } = draft;
  const currentEffort = draftEffort(draft);
  const currentModel = draftModel(draft);
  const { selected, issue, size, images } = payload(draft);
  const files = parts.some((p) => !p.message);
  const open = useRef<(() => void) | null>(null);
  const linked = !!draft.mentions?.some(m => m.choice.network);
  web ||= linked;
  const editing = !!value.trim() || parts.length > 0;
  const selectedModelOption = modelOptions.find((m) => m.id === currentModel);
  const modelUnavailable = !generating && !!selectedModelOption && !selectedModelOption.available;
  const effortUnsupported = !generating && !!selectedModelOption && selectedModelOption.available && !selectedModelOption.efforts.includes(currentEffort);
  const invalid = (files && linked) || !!issue || parts.some((p) => !!p.issue) || !value.trim() || !ready || modelUnavailable || effortUnsupported;
  const showStop = generating && !editing;
  const sendDisabled = showStop ? !ready : (invalid || !!submitting);
  const alertText = linked && files
    ? '请移除文件或联网提及，再发送。'
    : modelUnavailable
      ? `模型 ${selectedModelOption.label} 当前不可用，请切换到可用模型或在“设置 → 模型”刷新。`
      : effortUnsupported
        ? `模型 ${selectedModelOption.label} 当前不支持「${effortLabels[currentEffort]}」思考强度（支持：${selectedModelOption.efforts.map((e) => effortLabels[e]).join(' / ')}），请调整思考强度或切换模型。`
        : submitError;
  const skipSessionFiles = generating ? (draft.skipFiles ?? !!runningSkipFiles) : !!draft.skipFiles;
  const displayEffort: ReasoningEffort = generating ? (runningEffort ?? (runningThinking ? 'high' : 'off')) : currentEffort;
  const displayModel: DeepSeekModelId = generating ? (runningModel ?? defaultModelId) : currentModel;
  const activeModelOption = modelOptions.find((m) => m.id === displayModel);
  const supportsImage = activeModelOption ? activeModelOption.supportsImage : displayModel === 'deepseek-flash';
  const showAssistVision = !supportsImage && !web && (images > 0 || (sharedImages > 0 && !skipSessionFiles));
  const pickerTitle = generating
    ? `本轮已固定使用 ${modelShortLabel(displayModel)}（思考：${effortLabels[displayEffort]}），追加将沿用当前配置；排队消息可在排队卡片单独设置`
    : `选择模型与思考强度（当前：${modelShortLabel(displayModel)} · 思考${effortLabels[displayEffort]}）`;
  const [dragging, drag] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);

  return <div className="column write-area">
    <div className={'composer' + (dragging ? ' dragging' : '')}
      onDragOver={(e) => { e.preventDefault(); drag(true); }}
      onDragLeave={(e) => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) drag(false); }}
      onDrop={(e) => { e.preventDefault(); drag(false); add(Array.from(e.dataTransfer.files)); }}>
      {(parts.length > 0 || shared > 0 || voiceOpen) && <div className="draft-info">
        {voiceOpen && <VoiceInputPanel
          disabled={!!submitting}
          sendSeq={sendSeq}
          onClose={() => setVoiceOpen(false)}
          onTranscript={(spoken) => {
            if (appendTranscript) {
              appendTranscript(spoken);
              return;
            }
            const sep = value && !/[\s\n]$/.test(value) ? ' ' : '';
            change(value + sep + spoken, draft.mentions ?? []);
            requestAnimationFrame(() => input.current?.focus());
          }}
        />}
        {!!parts.length && <Materials parts={parts} selected={selected} select={select} remove={remove} disabled={!!submitting}
          onOcrApply={applyOcr} onAddQuote={addQuote}/>}
        {!!parts.length && <small className={issue ? 'error' : 'file-hint'}>
          {issue || (parts.some((p) => p.issue) ? '本地预览，未发送。' :
            '将发送 ' + size.toLocaleString() + ' 字' + (images ? '及 ' + images + ' 张图' : '') +
            ' 至 DeepSeek。选中内容保存在本对话，可逐项删除。' + (files ? '本轮关闭联网与记忆写入。' : ''))}
        </small>}
        {(files || shared > 0) && <div className="file-policy">
          {files && <label>新文件<select aria-label="新文件使用范围" disabled={!!submitting} value={draft.once ? 'once' : 'thread'}
            onChange={(e) => options({ once: e.target.value === 'once' })}>
            <option value="thread">本会话可复用</option><option value="once">仅本轮</option>
          </select></label>}
          {shared > 0 && <label><input type="checkbox" checked={!skipSessionFiles && !web} disabled={!!submitting || web}
            onChange={(e) => options({ skipFiles: !e.target.checked })}/>可用会话资料 · {shared} 段</label>}
          {showAssistVision && <label className="vision-policy">
            <input type="checkbox" aria-label="允许 Flash 辅助识图" checked={!!draft.assistVision} disabled={!!submitting}
              onChange={(e) => options({ assistVision: e.target.checked })}/>
            允许 DeepSeek Flash 辅助识图（可能产生额外用量）
          </label>}
          <small>{showAssistVision && !draft.assistVision
            ? '当前模型不支持直接读图；可勾选 Flash 辅助识图（或发送后在确认卡授权）、切回 DeepSeek Flash 或移除图片'
            : web ? '联网时不附带旧文件' : (files && !draft.once || shared && !skipSessionFiles) ?
            '追问时可能重发至 DeepSeek，附带文件时关闭联网和记忆写入' : '仅保留原问答文字供后续参考'}</small>
        </div>}
      </div>}
      <Prompt draft={draft} input={input} open={open} disabled={!!submitting} files={files} add={add} update={change}
        placeholder={generating ? '追加消息…' : empty ? '给 Haharness 发送消息' : '继续对话…'}
        last={last} submit={() => {
          if (showStop) return;
          if (!sendDisabled) submit();
        }}/>
      <div className="tools">
        <button className="icon attach" disabled={!!submitting} title="添加文件或提及"
          onMouseDown={e => e.preventDefault()} onClick={() => open.current?.()}><Plus/></button>
        <button type="button" className="icon voice-btn" disabled={!!submitting} title="语音输入"
          aria-pressed={voiceOpen} onClick={() => setVoiceOpen((v) => !v)}><Mic/></button>
        <button className="web-option" aria-pressed={web && !files} disabled={!!submitting || linked || files}
          title={files ? '带文件时关闭联网' : linked ? '已由联网提及启用，仅本次发送可搜索和阅读网页，可能额外计费' : '仅本次发送可搜索和阅读网页，可能额外计费'}
          onClick={toggleWeb}><Globe/>联网</button>
        <ModelEffortPicker
          model={displayModel}
          effort={displayEffort}
          modelOptions={modelOptions}
          disabled={generating || !!submitting}
          ariaLabel="模型与思考设置"
          title={pickerTitle}
          onChangeModel={changeModel}
          onChangeEffort={changeEffort}
        />
        {generating && !invalid && !submitting && !hasQueued &&
          <button className="icon" title="本轮成功后自动发送" onClick={enqueue}><ListPlus/></button>}
        <button className="send" disabled={sendDisabled}
          title={showStop ? '停止生成' : generating ? '追加到当前任务 (Enter)' : '发送消息 (Enter)'}
          onClick={showStop ? stop : submit}>
          {showStop ? <Square fill="currentColor" size={12}/> : <ArrowUp size={18}/>}
        </button>
      </div>
    </div>
    {alertText && <small className="error" role="alert">{alertText}</small>}
  </div>;
}
