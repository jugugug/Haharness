import { Fragment, useCallback, useContext, useMemo, memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MemoryNavigation, Source } from './memory.js';
import { Body, Link, useAnswer, type InlineCitation, type Locate } from './answers.js';
import { Prompt, Question } from './mentions.js';
import { defaultModelId, draftEffort, draftModel, Materials, payload, type SelectParts, type Draft, type DraftMention } from './drafts.js';
import { ModelEffortPicker } from './model-picker.js';
import { SpeakControls, VoiceInputPanel } from './voice.js';
import { ArrowDown, ArrowUp, Check, Copy, FileText, Globe,
  Mic, Paperclip, Pencil, Play, Plus, RotateCcw, Square } from 'lucide-react';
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
  return <div className="sent-materials">{materials.map((part, i) => <details key={i} id={idPrefix + '-' + i}
    className={'reference' + (part.imageUrl ? ' has-image' : '')}>
    <summary title={part.title}>
      {part.imageUrl ? <img className="sent-thumb" alt={part.title} src={part.imageUrl}/> : <FileText/>}
      <span className="sent-meta">
        <span className="sent-title">{part.title}</span>
        {part.location && !part.imageUrl && <small>{part.location}</small>}
      </span>
    </summary>
    <div className="sent-body">
      {part.message && <button type="button" onClick={(e) => {
        const source = document.getElementById(part.message!);
        if (source) source.scrollIntoView({ block: 'center' });
        else e.currentTarget.textContent = '原消息已移除';
      }}>回到原消息</button>}
      {part.imageUrl ? <img className="sent-full" alt={part.title} src={part.imageUrl}/> : <pre>{part.text}</pre>}
      <div className="sent-controls">
        {!part.message && !detached && <label className="reuse-control">
          <input type="checkbox" checked={!!part.reusable} disabled={busy} onChange={(e) =>
            annotate(target, { type: 'reuse', index: i, enabled: e.target.checked, ...(revision && { revision }) })}/>
          允许本会话后续复用
        </label>}
        {deleting === i ? <div className="sent-confirm">
          <span>删除本地副本？本轮及后续将不再作为上下文。</span>
          <button type="button" onClick={() => setDeleting(-1)}>取消</button>
          <button type="button" className="danger" disabled={busy} onClick={() => { setDeleting(-1); detach(target, i, revision); }}>确认删除</button>
        </div> : <button type="button" className="sent-delete" disabled={busy} onClick={() => setDeleting(i)}>删除本地副本</button>}
      </div>
    </div>
  </details>)}</div>;
}

const Exchange = memo(function Exchange({ user, reply, busy, request, editor, confirm, detach, annotate, locate }: {
  locate: Locate;
  annotate: Annotate;
  editor: React.ReactNode; confirm: React.ReactNode;
  detach: Detach; user: Message; reply: Message; busy: boolean; request: (action: Change) => void;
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

export function Transcript({ thread, run, detach, annotate }: {
  annotate: Annotate; detach: Detach; thread: Thread; run: Run;
}) {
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
    <div className="viewport" ref={viewport} onScroll={({ currentTarget: el }) => setPinned(nearBottom(el))}>
      <div className="column">
        {messages.map((user, i) => {
          if (user.role !== 'user') return null;
          const form = pending?.target !== user.id ? null :
            <InlineAction action={pending} run={run} cancel={() => setPending(undefined)}
              count={(messages.length - i - 2) / 2}/>;
          return <Exchange annotate={annotate} detach={detach} key={user.id} user={user} reply={messages[i + 1]!}
            busy={busy || !!pending} request={request} locate={locate}
            editor={pending?.type === 'edit' ? form : null}
            confirm={pending?.type !== 'edit' ? form : null}/>;
        })}
      </div>
    </div>
    {!pinned && <button className="jump icon" title="回到底部" onClick={bottom}><ArrowDown/></button>}
  </div>;
}

export function Composer({ shared, sharedImages = 0, sendSeq = 0, appendTranscript, options, draft, change, submit, stop, generating, runningModel, runningThinking, runningEffort, runningSkipFiles, ready, input, empty, web, toggleWeb,
  add, remove, select, modelOptions, changeModel, changeEffort, last, submitError, submitting }: {
  shared: number; sharedImages?: number | undefined; sendSeq?: number | undefined;
  appendTranscript?: ((spoken: string) => void) | undefined;
  options: (values: Pick<Draft, 'once' | 'skipFiles' | 'assistVision'>) => void;
  web: boolean; toggleWeb: () => void;
  draft: Draft; change: (text: string, mentions: DraftMention[]) => void;
  submit: () => void; stop: () => void;
  generating: boolean; runningModel?: DeepSeekModelId | undefined; runningThinking?: boolean | undefined; runningEffort?: ReasoningEffort | undefined; runningSkipFiles?: boolean | undefined; ready: boolean; empty: boolean;
  input: React.RefObject<HTMLDivElement | null>;
  select: SelectParts; add: (files: File[]) => void; remove: (key: string) => void;
  modelOptions: readonly ModelOption[];
  changeModel: (model: DeepSeekModelId) => void;
  changeEffort: (effort: ReasoningEffort) => void;
  last: string;
  submitError?: string | undefined; submitting?: boolean | undefined;
}) {
  const { text: value, parts } = draft;
  const currentEffort = draftEffort(draft);
  const currentModel = draftModel(draft);
  const { selected, issue, images } = payload(draft);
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
    ? `本轮已固定使用 ${modelShortLabel(displayModel)}（思考：${effortLabels[displayEffort]}），追加将沿用当前配置`
    : `选择模型与思考强度（当前：${modelShortLabel(displayModel)} · 思考${effortLabels[displayEffort]}）`;
  const [dragging, drag] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const hasDraftPanel = parts.length > 0 || voiceOpen || showAssistVision;
  const includeOldFiles = !skipSessionFiles && !web;

  return <div className="column write-area">
    <div className={'composer' + (dragging ? ' dragging' : '')}
      onDragOver={(e) => { e.preventDefault(); drag(true); }}
      onDragLeave={(e) => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) drag(false); }}
      onDrop={(e) => { e.preventDefault(); drag(false); add(Array.from(e.dataTransfer.files)); }}>
      {hasDraftPanel && <div className="draft-info">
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
        {!!parts.length && <Materials parts={parts} selected={selected} select={select} remove={remove} disabled={!!submitting}/>}
        {!!parts.length && <div className="attachment-bar">
          {issue ? <small className="error">{issue}</small> :
            !parts.some((p) => p.issue) && <small className="file-hint">将发送至 DeepSeek，本轮关闭联网与记忆写入</small>}
          {files && <label className="once-toggle">
            <input type="checkbox" aria-label="仅本轮使用" checked={!!draft.once} disabled={!!submitting}
              onChange={(e) => options({ once: e.target.checked })}/>
            仅本轮
          </label>}
        </div>}
        {showAssistVision && <div className="attachment-bar vision-bar">
          <label className="vision-policy">
            <input type="checkbox" aria-label="允许 Flash 辅助识图" checked={!!draft.assistVision} disabled={!!submitting}
              onChange={(e) => options({ assistVision: e.target.checked })}/>
            允许 DeepSeek Flash 辅助识图（可能产生额外用量）
          </label>
          {!draft.assistVision && <small className="file-hint">当前模型不支持直接读图，可勾选辅助识图或发送后确认</small>}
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
        {shared > 0 && <button type="button" className="session-files-toggle"
          aria-label="包含会话文件" aria-pressed={includeOldFiles} disabled={!!submitting || web}
          title={web ? '联网时不附带会话文件' : includeOldFiles ? '本轮包含先前会话文件（点击可排除）' : '本轮已排除先前会话文件（点击恢复）'}
          onClick={() => options({ skipFiles: includeOldFiles })}>
          <Paperclip/><span>会话文件</span>
        </button>}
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
