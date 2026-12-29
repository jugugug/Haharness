import { ApprovalBar } from './execution.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Ellipsis, Moon, PanelLeft, SquarePen, Sun, Trash2, X } from 'lucide-react';
import { Composer, Transcript } from './conversation.js';
import { MemoryNavigation, Settings } from './memory.js';
import { effectiveSkipFiles, revisionsOf, type DeepSeekModelId, type ModelOption, type ReasoningEffort, type Reference } from '../src/desktop/protocol.js';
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
