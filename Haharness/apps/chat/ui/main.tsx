import { ApprovalBar } from './execution.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Ellipsis, Moon, PanelLeft, SquarePen, Sun, Trash2, X } from 'lucide-react';
import { Composer, QueueCard, Transcript, type QueuedItem } from './conversation.js';
import { ContextInfo } from './context-info.js';
import { MemoryNavigation, Settings } from './memory.js';
import { effectiveSkipFiles, restoreRecoveredParts, revisionsOf, type DeepSeekModelId, type ModelOption, type ReasoningEffort, type Reference, type Revision } from '../src/desktop/protocol.js';
import { Sidebar, useSidebar } from './sidebar.js';
import { defaultModelId, draftEffort, draftModel, emptyDraft, payload, useDrafts, type Draft, type DraftMention } from './drafts.js';
import { useChat } from './use-chat.js';
import './style.css';
import './workspace.css';

// 只在已渲染的正文上标记命中，不改动 React 管理的 Markdown DOM。
function reveal(item: HTMLElement, match?: string) {
  const body = item.querySelector<HTMLElement>('.question, .markdown') ?? item;
  const detail = match && Array.from(body.querySelectorAll<HTMLDetailsElement>('details.reference'))
    .find((el) => el.textContent?.toLowerCase().includes(match));
  if (detail) detail.open = true;
  const target = detail || body;
  const ranges: Range[] = [];
  if (match) {
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node && ranges.length < 100; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      const index = text.toLowerCase().indexOf(match);
      if (index < 0 || index + match.length > text.length) continue;
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + match.length);
      ranges.push(range);
    }
  }
  const marked = new Highlight(...ranges);
  CSS.highlights.set('search-hit', marked);
  const first = ranges[0]?.startContainer.parentElement;
  (first ?? target).scrollIntoView({ block: first ? 'center' : 'start' });
  item.classList.add('highlight');
  setTimeout(() => {
    if (CSS.highlights.get('search-hit') === marked) CSS.highlights.delete('search-hit');
    item.classList.remove('highlight');
  }, 2500);
}

function normalizedMentions(data: Draft) {
  const trimOffset = data.text.length - data.text.trimStart().length;
  return (data.mentions ?? []).map((m) => ({ id: m.id, offset: m.offset - trimOffset }));
}

function sameDraft(a: Draft, b: Draft) {
  return a === b || (
    a.text === b.text &&
    a.parts.length === b.parts.length &&
    a.parts.every((p, i) => p.key === b.parts[i]?.key) &&
    JSON.stringify(a.mentions ?? []) === JSON.stringify(b.mentions ?? [])
  );
}

const effortNames: Record<ReasoningEffort, string> = {
  off: '关闭',
  low: '低',
  high: '高',
  max: '最高',
};

const fallbackModelOptions: ModelOption[] = [
  { id: 'deepseek-flash', label: 'DeepSeek Flash', shortLabel: 'Flash', available: true, verified: false, effortVerified: false, supportsImage: true, efforts: ['off', 'low', 'high', 'max'] },
  { id: 'deepseek-v4-pro', label: 'DeepSeek Pro', shortLabel: 'Pro', available: true, verified: false, effortVerified: false, supportsImage: false, efforts: ['off', 'low', 'high', 'max'] },
];

function App() {
  const chat = useChat();
  const { threads, current, select } = chat;
  const id = chat.active;
  const lastReply = current?.messages.at(-1);
  const busy = lastReply?.status === 'generating';
  const runningSkipFiles = busy ? effectiveSkipFiles(current?.messages.at(-2), lastReply) : undefined;
  const runningModel: DeepSeekModelId | undefined = busy
    ? (lastReply?.requestedModel === 'deepseek-v4-pro' ? 'deepseek-v4-pro' : defaultModelId)
    : undefined;
  const runningEffort: ReasoningEffort | undefined = busy
    ? (lastReply?.thinkingEffort ?? (lastReply?.thinking ? 'high' : 'off'))
    : undefined;
  const { visible, drawer, toggle, showSearch, dismiss } = useSidebar();
  const [dark, setDark] = useState(() => localStorage.dark === 'true');
  const { drafts, patch, attach, storageError } = useDrafts();
  const [modelOptions, setModelOptions] = useState<ModelOption[]>(fallbackModelOptions);
  const [queue, setQueue] = useState<Record<string, QueuedItem>>({});
  const [submitErrors, setSubmitErrors] = useState<Record<string, string>>({});
  const [sendSeqs, setSendSeqs] = useState<Record<string, number>>({});
  const [submittingThreads, setSubmittingThreads] = useState<Record<string, boolean>>({});
  const bumpSendSeq = useCallback((destination: string) => {
    setSendSeqs((all) => ({ ...all, [destination]: (all[destination] ?? 0) + 1 }));
  }, []);
  const submittingRef = useRef(new Set<string>());
  const [exportStatus, exported] = useState('');
  const [editing, edit] = useState('');
  const [deleting, confirm] = useState(false);
  const target = threads.find((t) => t.id === editing);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [settings, open] = useState<'记忆' | '个性化' | '模型' | '通用'>();
  const draft = drafts[id] ?? emptyDraft;
  const activeRef = useRef(id);
  activeRef.current = id;
  const [webFor, enableWeb] = useState<string>();
  const web = webFor === id;
  const decision = current?.messages.find((m) => m.decision);
  const shared = current?.messages.flatMap((m, i) => {
    if (m.role !== 'user') return [];
    const reply = current.messages[i + 1];
    if (reply?.detached) return [];
    return [
      ...(m.materials?.filter((p) => p.reusable && !p.message) ?? []),
      ...revisionsOf(reply).flatMap((r) => r.materials?.filter((p) => p.reusable && !p.message) ?? []),
    ];
  }) ?? [];
  const sharedImages = shared.filter((p) => !!p.imageUrl).length;
  const refreshModelOptions = useCallback(() => {
    void window.chat.accountStatus().then((status) => {
      if (status.availableModels?.length) setModelOptions(status.availableModels);
    }).catch(() => {});
  }, []);
  useEffect(() => { refreshModelOptions(); }, [refreshModelOptions]);
  useEffect(() => { enableWeb(undefined); }, [id]);

  const clearSubmitError = useCallback((destination: string) => {
    setSubmitErrors((all) => {
      if (!(destination in all)) return all;
      const next = { ...all };
      delete next[destination];
      return next;
    });
  }, []);

  const change = (text: string, mentions: DraftMention[] = []) => {
    clearSubmitError(id);
    patch(id, (d) => ({ ...d, text, mentions }));
  };
  const choose = useCallback((next: string) => {
    dismiss();
    select(next);
    requestAnimationFrame(() => input.current?.focus());
  }, [select, dismiss]);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.dark = String(dark);
  }, [dark]);
  useEffect(() => {
    if (editing) {
      dialog.current?.showModal();
      dialog.current?.querySelector('input')?.select();
    }
  }, [editing]);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (document.querySelector('dialog[open]') || event.isComposing) return;
      if (event.key === 'Escape' && drawer) {
        dismiss();
        return;
      }
      if (!event.ctrlKey && !event.metaKey) return;
      switch (event.key.toLowerCase()) {
        case 'b': toggle(); break;
        case 'n': choose(''); break;
        case 'k':
          showSearch();
          requestAnimationFrame(() => search.current?.focus());
          break;
        default: return;
      }
      event.preventDefault();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [choose, drawer, dismiss, toggle, showSearch]);

  async function deliver(destination: string, data: Draft, network: boolean) {
    const chosenModel = draftModel(data);
    const chosenEffort = draftEffort(data);
    const matched = modelOptions.find((m) => m.id === chosenModel);
    if (matched && !matched.available) {
      chat.setNotice(`当前账户暂不可用模型 ${matched.label}，请重新选择可用模型或在“设置 → 模型”刷新。`);
      return;
    }
    if (matched && !matched.efforts.includes(chosenEffort)) {
      const supported = matched.efforts.map((e) => effortNames[e]).join(' / ');
      chat.setNotice(`模型 ${matched.label} 当前不支持「${effortNames[chosenEffort]}」思考强度（支持：${supported}），请调整思考强度或切换模型。`);
      return;
    }
    const createdId = destination ? undefined : crypto.randomUUID();
    bumpSendSeq(destination);
    const keepModel: Draft = chosenModel !== defaultModelId ? { ...emptyDraft, model: chosenModel } : emptyDraft;
    if (destination) {
      patch(destination, () => keepModel);
    } else {
      patch('', () => emptyDraft);
      if (createdId && chosenModel !== defaultModelId) patch(createdId, () => keepModel);
    }
    clearSubmitError(destination);
    const ok = await chat.run({
      type: 'send',
      question: data.text.trim(),
      mentions: normalizedMentions(data),
      web: network,
      skipFiles: !!data.skipFiles,
      ...(data.assistVision && !network && { assistVision: true }),
      model: chosenModel,
      thinkingEffort: chosenEffort,
      thinking: chosenEffort !== 'off',
      materials: payload(data).materials,
    }, destination, createdId);
    if (!ok) {
      if (createdId) patch(createdId, () => emptyDraft);
      patch(destination, (d) => d.text || d.parts.length ? d : data);
    }
  }

  // 自动发送排队消息时保留冻结的模型、联网、旧文件排除与思考设置，出队前再验可用性与冲突，绝不静默换模型或覆盖主草稿。
  async function deliverQueued(destination: string, item: QueuedItem) {
    const { draft: frozen, web: frozenWeb } = item;
    const chosenModel = draftModel(frozen);
    const chosenEffort = draftEffort(frozen);
    let latestOptions = modelOptions;
    try {
      const status = await window.chat.accountStatus();
      if (status.availableModels?.length) {
        latestOptions = status.availableModels;
        setModelOptions(status.availableModels);
      }
    } catch { /* 查询失败沿用当前缓存选项，主进程仍做最终校验 */ }
    const matched = latestOptions.find((m) => m.id === chosenModel);
    if (matched && !matched.available) {
      setQueue((all) => ({
        ...all,
        [destination]: { ...item, replyId: '', runId: '', state: 'held', reason: `模型 ${matched.label} 当前不可用，请重新选择后发送` },
      }));
      return;
    }
    if (matched && !matched.efforts.includes(chosenEffort)) {
      const supported = matched.efforts.map((e) => effortNames[e]).join(' / ');
      setQueue((all) => ({
        ...all,
        [destination]: {
          ...item,
          replyId: '',
          runId: '',
          state: 'held',
          reason: `模型 ${matched.label} 当前不支持「${effortNames[chosenEffort]}」思考强度（支持：${supported}），请调整后再发送`,
        },
      }));
      return;
    }
    const linked = !!frozen.mentions?.some((m) => m.choice.network);
    const hasFiles = frozen.parts.some((p) => !p.message);
    const built = payload(frozen);
    if (!frozen.text.trim() || built.issue || frozen.parts.some((p) => !!p.issue) || ((frozenWeb || linked) && hasFiles)) {
      const reason = ((frozenWeb || linked) && hasFiles)
        ? '联网设置与本地文件冲突，已保留待发内容'
        : (built.issue || '待发资料无效，已保留待发内容');
      setQueue((all) => ({ ...all, [destination]: { ...item, replyId: '', runId: '', state: 'held', reason } }));
      return;
    }
    const ok = await chat.run({
      type: 'send',
      question: frozen.text.trim(),
      mentions: normalizedMentions(frozen),
      web: frozenWeb,
      skipFiles: !!frozen.skipFiles || frozenWeb || linked,
      ...(frozen.assistVision && !frozenWeb && !linked && { assistVision: true }),
      model: chosenModel,
      thinkingEffort: chosenEffort,
      thinking: chosenEffort !== 'off',
      materials: built.materials,
    }, destination);
    if (!ok) {
      setQueue((all) => ({
        ...all,
        [destination]: { ...item, replyId: '', runId: '', state: 'held', reason: '自动发送失败，已保留待发内容' },
      }));
    }
  }

  function enqueueCurrent() {
    if (!busy || !lastReply?.run?.id || queue[id]) return;
    const linked = !!draft.mentions?.some((m) => m.choice.network);
    const hasFiles = draft.parts.some((p) => !p.message);
    const frozenWeb = web && !hasFiles;
    const frozen = structuredClone(draft);
    const chosenModel = draft.model ?? runningModel ?? defaultModelId;
    frozen.model = chosenModel;
    const effort = draftEffort(frozen);
    frozen.thinkingEffort = effort;
    frozen.thinking = effort !== 'off';
    const skipSession = draft.skipFiles ?? !!runningSkipFiles;
    if (frozenWeb || linked || skipSession) frozen.skipFiles = true;
    setQueue((all) => ({
      ...all,
      [id]: { replyId: lastReply.id, runId: lastReply.run!.id, draft: frozen, web: frozenWeb, state: 'queued' },
    }));
    bumpSendSeq(id);
    patch(id, (d) => d.model && d.model !== defaultModelId ? { ...emptyDraft, model: d.model } : emptyDraft);
    clearSubmitError(id);
    enableWeb(undefined);
    requestAnimationFrame(() => input.current?.focus());
  }

  function setQueuedModel(key: string, model: DeepSeekModelId) {
    setQueue((all) => {
      const item = all[key];
      if (!item) return all;
      return { ...all, [key]: { ...item, draft: { ...item.draft, model } } };
    });
  }

  function setQueuedEffort(key: string, effort: ReasoningEffort) {
    setQueue((all) => {
      const item = all[key];
      if (!item) return all;
      return {
        ...all,
        [key]: { ...item, draft: { ...item.draft, thinkingEffort: effort, thinking: effort !== 'off' } },
      };
    });
  }

  function toggleQueuedThinking(key: string) {
    setQueue((all) => {
      const item = all[key];
      if (!item) return all;
      const next: ReasoningEffort = draftEffort(item.draft) === 'off' ? 'high' : 'off';
      return {
        ...all,
        [key]: { ...item, draft: { ...item.draft, thinkingEffort: next, thinking: next !== 'off' } },
      };
    });
  }

  function withdrawQueue(key: string) {
    const item = queue[key];
    if (!item) return;
    const currentDraft = drafts[key] ?? emptyDraft;
    const hasDraft = !!currentDraft.text.trim() || currentDraft.parts.length > 0;
    if (!hasDraft) {
      setQueue((all) => { const next = { ...all }; delete next[key]; return next; });
      patch(key, () => item.draft);
      clearSubmitError(key);
      if (key === activeRef.current) {
        enableWeb(item.web ? key : undefined);
        requestAnimationFrame(() => input.current?.focus());
      }
    } else if (item.state === 'queued') {
      // 撤回时输入框已有另一份草稿：先取消自动发送并保留两边内容，绝不覆盖。
      setQueue((all) => ({
        ...all,
        [key]: { ...item, state: 'held', reason: '已取消排队，输入框已有草稿' },
      }));
    }
  }

  function discardQueue(key: string) {
    setQueue((all) => { const next = { ...all }; delete next[key]; return next; });
  }

  // 明确排队绑定具体 runId 及其真实终态，仅目标运行正常完成（非回滚）才自动发一次；
  // 重新生成回滚、停止或失败均保留待发内容且不覆盖主草稿。
  useEffect(() => {
    for (const [key, item] of Object.entries(queue)) {
      if (item.state !== 'queued') continue;
      const outcome = chat.outcomes[item.runId];
      const last = threads.find((t) => t.id === key)?.messages.at(-1);
      if (!outcome && last?.id === item.replyId && last.run?.id === item.runId && last.status === 'generating') continue;
      const succeeded = outcome
        ? (outcome.status === 'complete' && !outcome.rolledBack)
        : (last?.id === item.replyId && last.run?.id === item.runId && last.status === 'complete');
      if (succeeded) {
        setQueue((all) => {
          if (all[key] !== item) return all;
          const next = { ...all };
          delete next[key];
          return next;
        });
        void deliverQueued(key, item);
      } else {
        const status = outcome?.status ?? last?.status;
        const reason = status === 'stopped' ? '原回答已停止，待发内容已保留' : '原回答未完成，待发内容已保留';
        setQueue((all) => all[key] !== item ? all : ({ ...all, [key]: { ...item, state: 'held', reason } }));
      }
    }
  }, [threads, queue, chat.outcomes]);

  async function appendToRunning() {
    const destination = id;
    if (!destination || submittingRef.current.has(destination)) return;
    const targetRun = lastReply?.run?.id;
    const snapshot = draft;
    const snapshotWeb = web;
    if (!targetRun || !snapshot.text.trim()) {
      setSubmitErrors((all) => ({ ...all, [destination]: '当前任务已结束，这条消息未发出，内容已保留在输入框中。' }));
      return;
    }
    submittingRef.current.add(destination);
    setSubmittingThreads((all) => ({ ...all, [destination]: true }));
    clearSubmitError(destination);
    try {
      const mentions = normalizedMentions(snapshot);
      const materials = payload(snapshot).materials;
      const linked = !!snapshot.mentions?.some((m) => m.choice.network);
      const effectiveSkip = (snapshotWeb || linked) ? true : (snapshot.skipFiles ?? runningSkipFiles);
      await window.chat.control(destination, targetRun, {
        type: 'supplement',
        text: snapshot.text.trim(),
        ...(materials.length && { materials }),
        ...(mentions.length && { mentions }),
        ...(snapshotWeb && { web: true }),
        ...(snapshot.assistVision && !snapshotWeb && !linked && { assistVision: true }),
        ...(shared.length > 0 && effectiveSkip !== undefined ? { skipFiles: effectiveSkip } : effectiveSkip ? { skipFiles: true } : {}),
      });
      // 提交仅清除已确认的那份内容，避免覆盖用户刚写入的新内容，保留会话模型选择。
      bumpSendSeq(destination);
      patch(destination, (currentDraft) => sameDraft(currentDraft, snapshot)
        ? (currentDraft.model && currentDraft.model !== defaultModelId ? { ...emptyDraft, model: currentDraft.model } : emptyDraft)
        : currentDraft);
      if (webFor === destination) enableWeb(undefined);
      if (activeRef.current === destination) requestAnimationFrame(() => input.current?.focus());
    } catch (err) {
      const raw = err instanceof Error ? err.message.split('Error: ').at(-1)!.trim() : '';
      const message = !raw || raw === '任务已经结束' || raw === '任务已变化'
        ? '当前任务已结束，这条消息未发出，内容已保留在输入框中。'
        : raw;
      setSubmitErrors((all) => ({ ...all, [destination]: message }));
    } finally {
      submittingRef.current.delete(destination);
      setSubmittingThreads((all) => {
        const next = { ...all };
        delete next[destination];
        return next;
      });
    }
  }

  function submit() {
    if (busy) {
      void appendToRunning();
      return;
    }
    if (!draft.text.trim()) return;
    input.current?.focus();
    enableWeb(undefined);
    void deliver(id, draft, web);
  }

  function stopRunning() {
    if (!busy || !id) return;
    void window.chat.stop(id);
  }

  async function save(form: FormData) {
    const title = String(form.get('title') ?? '');
    try {
      if (deleting) {
        await chat.remove(editing);
        patch(editing, () => emptyDraft);
        discardQueue(editing);
        clearSubmitError(editing);
      } else {
        if (!title.trim()) return;
        await chat.rename(editing, title.trim(), { pinned: form.has('pinned'), archived: form.has('archived'),
          group: String(form.get('group') ?? '').trim() });
      }
      dialog.current?.close();
    } catch {
      chat.setNotice('保存失败，请稍后再试。');
    }
  }

  function visit(ref: Reference, match?: string) {
    dismiss();
    open(undefined);
    select(ref.thread);
    requestAnimationFrame(() => {
      const item = document.getElementById(ref.message);
      if (!item) { chat.setNotice('此消息已移除。'); return; }
      item.querySelector<HTMLButtonElement>('.fold-reply[aria-expanded=false]')?.click();
      requestAnimationFrame(() => reveal(item, match));
    });
  }

  const queuedItem = queue[id];
  const hasDraft = !!draft.text.trim() || draft.parts.length > 0;
  const lastAsked = revisionsOf(lastReply).at(-1)?.text ?? current?.messages.at(-2)?.content ?? '';

  async function recoverRollback(replyId: string, rev: Revision) {
    if (hasDraft) return;
    const { parts, hasLocalFiles } = restoreRecoveredParts(rev.materials);
    clearSubmitError(id);
    enableWeb(undefined);
    patch(id, () => ({ text: rev.text, parts, ...(hasLocalFiles && { once: true }) }));
    await chat.annotate(replyId, { type: 'clearRollback', revision: rev.id });
    requestAnimationFrame(() => input.current?.focus());
  }

  function dismissRollback(replyId: string, revId: string) {
    void chat.annotate(replyId, { type: 'clearRollback', revision: revId });
  }

  return <MemoryNavigation.Provider value={{ threads, visit, open }}>
    {settings && <Settings initial={settings} close={() => { open(undefined); refreshModelOptions(); }} dark={dark} toggleTheme={() => setDark(!dark)}/>}
    <header className="bar">
      <div className="identity">
        <span className="brand">Haharness</span>
        <button className="icon" aria-expanded={visible} aria-controls={visible ? 'sidebar' : undefined}
          title={visible ? '隐藏侧栏 (Ctrl+B)' : '显示侧栏 (Ctrl+B)'} onClick={toggle}><PanelLeft/></button>
      </div>
      <div className="quick-new">
        {!visible && <button className="icon" title="新对话 (Ctrl+N)" onClick={() => choose('')}><SquarePen/></button>}
      </div>
      <span className="title">{current?.title ?? '新对话'}</span>
      {current && !busy && <button className="icon" title="对话选项" onClick={() => edit(id)}><Ellipsis/></button>}
      <button className="icon theme" title={dark ? '浅色外观' : '深色外观'} onClick={() => setDark(!dark)}>
        {dark ? <Sun/> : <Moon/>}
      </button>
    </header>
    {drawer && <button className="drawer-scrim" aria-label="收起导航" onClick={dismiss}/>}
    {visible && <Sidebar threads={threads} active={id} visit={visit} select={choose} edit={edit}
      settings={() => { dismiss(); open('个性化'); }} search={search}/>}
    <main inert={drawer}>
      {storageError && <div className="notice">本地存储空间不足，草稿仅保留到本次退出。</div>}
      {chat.notice && <div className="notice" role="alert">{chat.notice}
        <button className="icon" onClick={() => chat.setNotice('')} title="关闭"><X/></button>
      </div>}
      <section className={current ? 'chat' : 'chat start'}>
        {current && decision && <div className="column pinned-decision">
          <button title={decision.decision} onClick={() => visit({ thread: id, message: decision.id })}>
            <strong>当前决定</strong><span>{decision.decision}</span></button>
          <button disabled={busy} onClick={() => void chat.annotate(decision.id, { type: 'decision', text: '' })}>取消固定</button>
        </div>}
        {current ? <Transcript annotate={chat.annotate} key={id} thread={current} run={chat.run} detach={chat.detach}
            hasDraft={hasDraft} recoverRollback={recoverRollback} dismissRollback={dismissRollback} quote={(material) => {
            if (draft.parts.length >= 6 || material.text.length > 12000)
              return chat.setNotice('请检查引用长度和附件数量。');
            const part = { ...material, key: crypto.randomUUID() };
            clearSubmitError(id);
            patch(id, (d) => ({ ...d, parts: [...d.parts, part] }));
            input.current?.focus();
          }}/> :
          <h1 className="intro">Haharness</h1>}
        {current && busy && lastReply?.run?.approval && <ApprovalBar key={lastReply.run.id} thread={id} reply={lastReply}/>}
        {queuedItem && <QueueCard item={queuedItem} hasDraft={hasDraft}
          modelOptions={modelOptions}
          changeModel={(model) => setQueuedModel(id, model)}
          changeEffort={(effort) => setQueuedEffort(id, effort)}
          toggleThinking={() => toggleQueuedThinking(id)}
          withdraw={() => withdrawQueue(id)} discard={() => discardQueue(id)}/>}
        <Composer key={'composer-' + id} shared={shared.length} sharedImages={sharedImages}
          sendSeq={sendSeqs[id] ?? 0}
          appendTranscript={(spoken) => {
            const destination = id;
            if (activeRef.current !== destination) return;
            clearSubmitError(destination);
            patch(destination, (latest) => {
              const sep = latest.text && !/[\s\n]$/.test(latest.text) ? ' ' : '';
              const nextText = (latest.text + sep + spoken).slice(0, 100000);
              return { ...latest, text: nextText };
            });
            requestAnimationFrame(() => input.current?.focus());
          }}
          options={(options) => { clearSubmitError(id); patch(id, (d) => ({ ...d, ...options })); }}
          input={input} empty={!current} draft={draft} change={change}
          modelOptions={modelOptions}
          changeModel={(model) => { clearSubmitError(id); patch(id, (d) => ({ ...d, model })); }}
          changeEffort={(effort) => patch(id, (d) => ({ ...d, thinkingEffort: effort, thinking: effort !== 'off' }))}
          think={() => patch(id, (d) => {
            const next: ReasoningEffort = draftEffort(d) === 'off' ? 'high' : 'off';
            return { ...d, thinkingEffort: next, thinking: next !== 'off' };
          })}
          last={lastAsked} hasQueued={!!queuedItem}
          enqueue={enqueueCurrent}
          add={(files) => {
            if (files.length + draft.parts.length > 6) return chat.setNotice('一次最多附带 6 份资料。');
            clearSubmitError(id);
            attach(id, files);
          }}
          select={(key, indices) => {
            clearSubmitError(id);
            patch(id, (d) => ({ ...d, parts: d.parts.map((p) => {
              if (p.key !== key) return p;
              const next = { ...p };
              if (indices) next.selected = indices;
              else delete next.selected;
              return next;
            }) }));
          }}
          remove={(key) => {
            clearSubmitError(id);
            patch(id, (d) => ({ ...d, parts: d.parts.filter((p) => p.key !== key) }));
          }}
          applyOcr={(key, segments) => {
            clearSubmitError(id);
            patch(id, (d) => ({ ...d, parts: d.parts.map((p) => p.key === key ? { ...p, segments } : p) }));
          }}
          addQuote={(material) => {
            if (draft.parts.length >= 6 || material.text.length > 12000)
              return chat.setNotice('请检查引用长度和附件数量。');
            const part = { ...material, key: crypto.randomUUID() };
            clearSubmitError(id);
            patch(id, (d) => ({ ...d, parts: [...d.parts, part] }));
          }}
          web={web} toggleWeb={() => { clearSubmitError(id); enableWeb(web ? undefined : id); }}
          generating={busy} runningModel={runningModel} runningThinking={busy ? !!lastReply?.thinking : undefined}
          runningEffort={runningEffort}
          runningSkipFiles={runningSkipFiles} ready={chat.ready} submit={submit} stop={stopRunning}
          submitError={submitErrors[id]} submitting={!!submittingThreads[id]}/>
        {current && <ContextInfo key={lastReply?.id} thread={current}
          jump={(message) => visit({ thread: id, message })}/>}
      </section>
    </main>
    <dialog ref={dialog} onClose={() => { edit(''); confirm(false); exported(''); }}>
      {target && <form onSubmit={(e) => {
        e.preventDefault();
        void save(new FormData(e.currentTarget));
      }}>
        <h2>{deleting ? '删除对话？' : '管理对话'}</h2>
        {deleting ? <p>将从本机删除「{target.title}」及其全部消息，无法撤销。</p> :
          <div className="organize">
            <label>对话名称<input name="title" aria-label="对话名称" defaultValue={target.title} maxLength={80} required/></label>
            <label>分组<input name="group" list="groups" aria-label="分组" defaultValue={target.group ?? ''}
              maxLength={32} placeholder="新建或选择已有分组"/></label>
            <datalist id="groups">{Array.from(new Set(threads.map((t) => t.group))).map((g) =>
              g && <option value={g} key={g}/>)}</datalist>
            <div className="checks">
              <label><input type="checkbox" name="pinned" defaultChecked={target.pinned}/>置顶</label>
              <label><input type="checkbox" name="archived" defaultChecked={target.archived}/>归档</label>
            </div>
            <button type="button" onClick={async () => {
              try { exported(await window.chat.exportMarkdown(target.id) ? '已导出' : ''); }
              catch { exported('未能导出，请检查文件路径与权限。'); }
            }}>导出 Markdown</button>
            <small>{exportStatus || '仅导出当前对话、已发送的引用与文本附件、网页来源。'}</small>
          </div>}
        <div className="dialog-actions">
          {!deleting && <button className="danger" type="button" onClick={() => confirm(true)}><Trash2/>删除</button>}
          <button className="cancel" type="button" onClick={() => dialog.current?.close()}>取消</button>
          <button type="submit" className={deleting ? 'confirm' : 'save'}>{deleting ? '确认删除' : '保存'}</button>
        </div>
      </form>}
    </dialog>
  </MemoryNavigation.Provider>;
}

createRoot(document.getElementById('root')!).render(<App/>);
