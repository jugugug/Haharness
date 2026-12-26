import { RunControls } from './execution.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Ellipsis, Moon, PanelLeft, SquarePen, Sun, Trash2, X } from 'lucide-react';
import { Composer, Transcript } from './conversation.js';
import { ContextInfo } from './context-info.js';
import { MemoryNavigation, Settings } from './memory.js';
import type { Reference } from '../src/desktop/protocol.js';
import { Sidebar, useSidebar } from './sidebar.js';
import { emptyDraft, payload, useDrafts, type Draft, type DraftMention } from './drafts.js';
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

function App() {
  const chat = useChat();
  const { threads, current, select } = chat;
  const id = chat.active;
  const busy = current?.messages.at(-1)?.status === 'generating';
  const { visible, drawer, toggle, showSearch, dismiss } = useSidebar();
  const [dark, setDark] = useState(() => localStorage.dark === 'true');
  const { drafts, patch, attach, storageError } = useDrafts();
  const [extras, setExtras] = useState<Record<string, { run: string; text: string }>>({});
  const extra = extras[id];
  const editExtra = (value?: string) => {
    const run = current?.messages.at(-1)?.run?.id;
    setExtras((all) => {
      const next = { ...all };
      if (value === undefined || !run) delete next[id];
      else next[id] = { run, text: value };
      return next;
    });
  };
  const [queue, setQueue] = useState<Record<string, string>>({});
  const [exportStatus, exported] = useState('');
  const [editing, edit] = useState('');
  const [deleting, confirm] = useState(false);
  const target = threads.find((t) => t.id === editing);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [settings, open] = useState<'记忆' | '个性化' | '通用'>();
  const draft = drafts[id] ?? emptyDraft;
  const [webFor, enableWeb] = useState<string>();
  const web = webFor === id;
  const decision = current?.messages.find((m) => m.decision);
  const shared = current?.messages.flatMap((m, i) =>
    current.messages[i + 1]?.detached ? [] : m.materials?.filter((p) => p.reusable) ?? []) ?? [];
  useEffect(() => { enableWeb(undefined); }, [id]);

  const change = (text: string, mentions: DraftMention[] = []) => patch(id, (d) => ({ ...d, text, mentions }));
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
    patch(destination, () => emptyDraft);
    const ok = await chat.run({ type: 'send', question: data.text.trim(),
      mentions: (data.mentions ?? []).map(m=>({id:m.id, offset:m.offset-(data.text.length-data.text.trimStart().length)})), web: network, skipFiles: !!data.skipFiles,
      thinking: !!data.thinking, materials: payload(data).materials }, destination);
    if (!ok) patch(destination, (d) => d.text || d.parts.length ? d : data);
  }

  function withdraw(key: string) {
    setQueue((all) => { const next = { ...all }; delete next[key]; return next; });
  }

  // 明确排队后只跟随指定回答，切换会话不改变目标。非正常结束保留草稿。
  useEffect(() => {
    for (const [key, reply] of Object.entries(queue)) {
      const last = threads.find((t) => t.id === key)?.messages.at(-1);
      if (last?.id === reply && last.status === 'generating') continue;
      withdraw(key);
      const data = drafts[key];
      if (data && last?.id === reply && last.status === 'complete') void deliver(key, data, false);
    }
  }, [threads, queue]);

  function submit() {
    if (busy) { withdraw(id); return void window.chat.stop(id); }
    if (!draft.text.trim() || queue[id]) return;
    input.current?.focus();
    enableWeb(undefined);
    void deliver(id, draft, web);
  }

  async function save(form: FormData) {
    const title = String(form.get('title') ?? '');
    try {
      if (deleting) {
        await chat.remove(editing);
        patch(editing, () => emptyDraft);
        withdraw(editing);
        setExtras((all) => { const next = { ...all }; delete next[editing]; return next; });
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

  return <MemoryNavigation.Provider value={{ threads, visit, open }}>
    {settings && <Settings initial={settings} close={() => open(undefined)} dark={dark} toggleTheme={() => setDark(!dark)}/>}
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
        {current ? <Transcript annotate={chat.annotate} key={id} thread={current} run={chat.run} detach={chat.detach} quote={(material) => {
            if (queue[id] || draft.parts.length >= 6 || material.text.length > 12000)
              return chat.setNotice('请先撤回排队，或检查引用长度和附件数量。');
            const part = { ...material, key: crypto.randomUUID() };
            patch(id, (d) => ({ ...d, parts: [...d.parts, part] }));
            input.current?.focus();
          }}/> :
          <h1 className="intro">Haharness</h1>}
        {current && busy && <RunControls key={current.messages.at(-1)?.run?.id} thread={id} reply={current.messages.at(-1)!}
          extra={extra?.run === current.messages.at(-1)?.run?.id ? extra?.text : undefined} edit={editExtra}/>}
        {current && extra?.text.trim() && (!busy || extra.run !== current.messages.at(-1)?.run?.id) &&
          <div className="column run-controls"><div className="run-bar">
            <span>原任务已结束，这条补充尚未发送</span>
            <div className="run-buttons">
              <button onClick={() => editExtra()}>放弃补充</button>
              <button disabled={!!queue[id]} className="accept" onClick={() => {
                change([draft.text, extra.text].filter(Boolean).join('\n'),draft.mentions); editExtra();
                input.current?.focus();
              }}>加入草稿</button>
            </div>
          </div><small className="unsent-extra">{extra.text}</small></div>}
        <Composer key={'composer-'+id} shared={shared.length} options={(options) => patch(id, (d) => ({ ...d, ...options }))} input={input} empty={!current} draft={draft} change={change}
          think={() => patch(id, (d) => ({ ...d, thinking: !d.thinking }))}
          last={current?.messages.at(-2)?.content ?? ''} queued={!!queue[id]} withdraw={() => withdraw(id)}
          enqueue={() => setQueue((all) => ({ ...all, [id]: current!.messages.at(-1)!.id }))}
          add={(files) => {
            if (files.length + draft.parts.length > 6) return chat.setNotice('一次最多附带 6 份资料。');
            attach(id, files);
          }}
          select={(key, indices) => patch(id, (d) => ({ ...d, parts: d.parts.map((p) => {
            if (p.key !== key) return p;
            const next = { ...p };
            if (indices) next.selected = indices;
            else delete next.selected;
            return next;
          }) }))}
          remove={(key) => patch(id, (d) => ({ ...d, parts: d.parts.filter((p) => p.key !== key) }))}
          web={web} toggleWeb={() => enableWeb(web ? undefined : id)}
          generating={busy} ready={chat.ready} submit={submit}/>
        {current && <ContextInfo key={current.messages.at(-1)?.id} thread={current}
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
