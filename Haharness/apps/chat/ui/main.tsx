import { ApprovalBar } from './execution.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Archive, Download, Ellipsis, Folder, Moon, PanelLeft, Pencil, Pin, SquarePen, Sun, Trash2, X } from 'lucide-react';
import { Composer, Transcript } from './conversation.js';
import { MemoryNavigation, Settings } from './memory.js';
import { effectiveSkipFiles, revisionsOf, type DeepSeekModelId, type ModelOption, type ReasoningEffort, type Reference, type Thread } from '../src/desktop/protocol.js';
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

type ThreadModal = { kind: 'rename' | 'group' | 'delete'; id: string };
type ThreadMenuState = { id: string; anchor: HTMLButtonElement };

function ThreadMenu({ target, anchor, onClose, onRename, onTogglePin, onGroup, onToggleArchive, onExport, onDelete }: {
  target: Thread;
  anchor: HTMLButtonElement;
  onClose: (restoreFocus?: boolean) => void;
  onRename: () => void;
  onTogglePin: () => void;
  onGroup: () => void;
  onToggleArchive: () => void;
  onExport: () => void;
  onDelete: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 8, top: 52 });

  useLayoutEffect(() => {
    const rect = anchor.getBoundingClientRect();
    const el = menuRef.current;
    const width = el?.offsetWidth || 176;
    const height = el?.offsetHeight || 232;
    const margin = 8;
    const gap = 4;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = Math.round(rect.left);
    if (left + width > vw - margin) left = Math.round(rect.right - width);
    left = Math.max(margin, Math.min(vw - width - margin, left));
    let top = Math.round(rect.bottom + gap);
    if (top + height > vh - margin) {
      const above = Math.round(rect.top - height - gap);
      top = above >= margin ? above : Math.max(margin, vh - height - margin);
    }
    setPos({ left, top });
  }, [anchor]);

  useEffect(() => {
    requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    });
    const onDown = (e: MouseEvent) => {
      const node = e.target as Node | null;
      if (node && (menuRef.current?.contains(node) || anchor.contains(node))) return;
      onClose(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose(true);
      }
    };
    const onScrollOrResize = () => onClose(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [anchor, onClose]);

  function handleMenuKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
    if (!items.length) return;
    e.preventDefault();
    const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Home') items[0]!.focus();
    else if (e.key === 'End') items[items.length - 1]!.focus();
    else if (e.key === 'ArrowDown') items[(currentIdx + 1 + items.length) % items.length]!.focus();
    else items[(currentIdx - 1 + items.length) % items.length]!.focus();
  }

  return createPortal(
    <div
      ref={menuRef}
      className="thread-menu"
      role="menu"
      aria-label="对话操作"
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={handleMenuKeyDown}
    >
      <button type="button" role="menuitem" onClick={onRename}><Pencil/><span>重命名</span></button>
      <button type="button" role="menuitem" onClick={onTogglePin}><Pin/><span>{target.pinned ? '取消置顶' : '置顶'}</span></button>
      <button type="button" role="menuitem" onClick={onGroup}>
        <Folder/><span>分组</span>{target.group && <small>{target.group}</small>}
      </button>
      <button type="button" role="menuitem" onClick={onToggleArchive}><Archive/><span>{target.archived ? '取消归档' : '归档'}</span></button>
      <button type="button" role="menuitem" onClick={onExport}><Download/><span>导出 Markdown</span></button>
      <div className="thread-menu-sep" role="separator"/>
      <button type="button" role="menuitem" className="danger" onClick={onDelete}><Trash2/><span>删除</span></button>
    </div>,
    document.body,
  );
}

function ThreadModalDialog({ kind, target, groups, onSubmit, onClose }: {
  kind: ThreadModal['kind'];
  target: Thread;
  groups: string[];
  onSubmit: (form: FormData) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) {
      el.showModal();
      el.querySelector('input')?.select();
    }
    return () => { if (el?.open) el.close(); };
  }, []);

  return <dialog ref={ref} className="thread-modal" onClose={onClose}
    onClick={(e) => { if (e.target === ref.current) onClose(); }}>
    <form onSubmit={(e) => {
      e.preventDefault();
      onSubmit(new FormData(e.currentTarget));
    }}>
      <h2>{kind === 'delete' ? '删除对话？' : kind === 'rename' ? '重命名对话' : '设置分组'}</h2>
      {kind === 'delete' && <p>将从本机删除「{target.title}」及其全部消息，无法撤销。</p>}
      {kind === 'rename' && <div className="organize">
        <label>对话名称<input name="title" aria-label="对话名称" defaultValue={target.title} maxLength={80} required/></label>
      </div>}
      {kind === 'group' && <div className="organize">
        <label>分组<input name="group" list="groups" aria-label="分组" defaultValue={target.group ?? ''}
          maxLength={32} placeholder="新建或选择已有分组，留空可清除"/></label>
        <datalist id="groups">{groups.map((g) => <option value={g} key={g}/>)}</datalist>
      </div>}
      <div className="dialog-actions">
        <button className="cancel" type="button" onClick={onClose}>取消</button>
        <button type="submit" className={kind === 'delete' ? 'confirm' : 'save'}>
          {kind === 'delete' ? '确认删除' : '保存'}
        </button>
      </div>
    </form>
  </dialog>;
}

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
  const [submitErrors, setSubmitErrors] = useState<Record<string, string>>({});
  const [sendSeqs, setSendSeqs] = useState<Record<string, number>>({});
  const [submittingThreads, setSubmittingThreads] = useState<Record<string, boolean>>({});
  const bumpSendSeq = useCallback((destination: string) => {
    setSendSeqs((all) => ({ ...all, [destination]: (all[destination] ?? 0) + 1 }));
  }, []);
  const submittingRef = useRef(new Set<string>());
  const [menu, setMenu] = useState<ThreadMenuState>();
  const [modal, setModal] = useState<ThreadModal>();
  const [toast, setToast] = useState('');
  const menuTarget = menu ? threads.find((t) => t.id === menu.id) : undefined;
  const modalTarget = modal ? threads.find((t) => t.id === modal.id) : undefined;
  const input = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [settings, open] = useState<'记忆' | '个性化' | '模型' | '通用'>();
  const draft = drafts[id] ?? emptyDraft;
  const activeRef = useRef(id);
  activeRef.current = id;
  const [webFor, enableWeb] = useState<string>();
  const web = webFor === id;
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
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 2600);
    return () => clearTimeout(timer);
  }, [toast]);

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
    setMenu(undefined);
    dismiss();
    select(next);
    requestAnimationFrame(() => input.current?.focus());
  }, [select, dismiss]);

  const openThreadMenu = useCallback((threadId: string, anchor: HTMLButtonElement) => {
    setMenu((prev) => (prev && prev.id === threadId && prev.anchor === anchor ? undefined : { id: threadId, anchor }));
  }, []);

  const closeThreadMenu = useCallback((restoreFocus = false) => {
    setMenu((prev) => {
      if (restoreFocus) requestAnimationFrame(() => prev?.anchor.focus());
      return undefined;
    });
  }, []);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.dark = String(dark);
  }, [dark]);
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
    const linked = !!data.mentions?.some((m) => m.choice.network);
    const ok = await chat.run({
      type: 'send',
      question: data.text.trim(),
      mentions: normalizedMentions(data),
      web: network,
      skipFiles: !!data.skipFiles,
      ...(data.assistVision && !linked && { assistVision: true }),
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
      const effectiveSkip = linked ? true : (snapshot.skipFiles ?? runningSkipFiles);
      await window.chat.control(destination, targetRun, {
        type: 'supplement',
        text: snapshot.text.trim(),
        ...(materials.length && { materials }),
        ...(mentions.length && { mentions }),
        ...(snapshotWeb && { web: true }),
        ...(snapshot.assistVision && !linked && { assistVision: true }),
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

  async function toggleThreadFlag(target: Thread, field: 'pinned' | 'archived') {
    setMenu(undefined);
    try {
      await chat.rename(target.id, target.title, {
        pinned: field === 'pinned' ? !target.pinned : !!target.pinned,
        archived: field === 'archived' ? !target.archived : !!target.archived,
        group: target.group ?? '',
      });
    } catch {
      chat.setNotice('保存失败，请稍后再试。');
    }
  }

  async function exportThread(target: Thread) {
    setMenu(undefined);
    try {
      if (await window.chat.exportMarkdown(target.id)) setToast('已导出 Markdown');
    } catch {
      chat.setNotice('未能导出，请检查文件路径与权限。');
    }
  }

  async function submitModal(form: FormData) {
    if (!modal || !modalTarget) return;
    try {
      if (modal.kind === 'delete') {
        await chat.remove(modalTarget.id);
        patch(modalTarget.id, () => emptyDraft);
        clearSubmitError(modalTarget.id);
      } else if (modal.kind === 'rename') {
        const title = String(form.get('title') ?? '').trim();
        if (!title) return;
        await chat.rename(modalTarget.id, title, {
          pinned: !!modalTarget.pinned,
          archived: !!modalTarget.archived,
          group: modalTarget.group ?? '',
        });
      } else if (modal.kind === 'group') {
        const group = String(form.get('group') ?? '').trim();
        await chat.rename(modalTarget.id, modalTarget.title, {
          pinned: !!modalTarget.pinned,
          archived: !!modalTarget.archived,
          group,
        });
      }
      setModal(undefined);
    } catch {
      chat.setNotice('保存失败，请稍后再试。');
    }
  }

  function visit(ref: Reference, match?: string) {
    setMenu(undefined);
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

  const lastAsked = revisionsOf(lastReply).at(-1)?.text ?? current?.messages.at(-2)?.content ?? '';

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
      {current && !busy && <button className="icon" title="对话选项"
        aria-haspopup="menu" aria-expanded={menu?.id === id}
        onClick={(e) => openThreadMenu(id, e.currentTarget)}><Ellipsis/></button>}
      <button className="icon theme" title={dark ? '浅色外观' : '深色外观'} onClick={() => setDark(!dark)}>
        {dark ? <Sun/> : <Moon/>}
      </button>
    </header>
    {drawer && <button className="drawer-scrim" aria-label="收起导航" onClick={dismiss}/>}
    {visible && <Sidebar threads={threads} active={id} menuOpenId={menu?.id} visit={visit} select={choose}
      openMenu={openThreadMenu} settings={() => { setMenu(undefined); dismiss(); open('个性化'); }} search={search}/>}
    <main inert={drawer}>
      {storageError && <div className="notice">本地存储空间不足，草稿仅保留到本次退出。</div>}
      {chat.notice && <div className="notice" role="alert">{chat.notice}
        <button className="icon" onClick={() => chat.setNotice('')} title="关闭"><X/></button>
      </div>}
      {toast && <div className="toast" role="status">{toast}</div>}
      <section className={current ? 'chat' : 'chat start'}>
        {current ? <Transcript annotate={chat.annotate} key={id} thread={current} run={chat.run} detach={chat.detach}/> :
          <h1 className="intro">Haharness</h1>}
        {current && busy && lastReply?.run?.approval && <ApprovalBar key={lastReply.run.id} thread={id} reply={lastReply}/>}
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
          changeEffort={(effort) => { clearSubmitError(id); patch(id, (d) => ({ ...d, thinkingEffort: effort, thinking: effort !== 'off' })); }}
          last={lastAsked}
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
          web={web} toggleWeb={() => { clearSubmitError(id); enableWeb(web ? undefined : id); }}
          generating={busy} runningModel={runningModel} runningThinking={busy ? !!lastReply?.thinking : undefined}
          runningEffort={runningEffort}
          runningSkipFiles={runningSkipFiles} ready={chat.ready} submit={submit} stop={stopRunning}
          submitError={submitErrors[id]} submitting={!!submittingThreads[id]}/>
      </section>
    </main>
    {menu && menuTarget && <ThreadMenu
      target={menuTarget}
      anchor={menu.anchor}
      onClose={closeThreadMenu}
      onRename={() => { setMenu(undefined); setModal({ kind: 'rename', id: menuTarget.id }); }}
      onTogglePin={() => void toggleThreadFlag(menuTarget, 'pinned')}
      onGroup={() => { setMenu(undefined); setModal({ kind: 'group', id: menuTarget.id }); }}
      onToggleArchive={() => void toggleThreadFlag(menuTarget, 'archived')}
      onExport={() => void exportThread(menuTarget)}
      onDelete={() => { setMenu(undefined); setModal({ kind: 'delete', id: menuTarget.id }); }}
    />}
    {modal && modalTarget && <ThreadModalDialog
      kind={modal.kind}
      target={modalTarget}
      groups={Array.from(new Set(threads.map((t) => t.group).filter(Boolean))) as string[]}
      onSubmit={(form) => void submitModal(form)}
      onClose={() => setModal(undefined)}
    />}
  </MemoryNavigation.Provider>;
}

createRoot(document.getElementById('root')!).render(<App/>);
