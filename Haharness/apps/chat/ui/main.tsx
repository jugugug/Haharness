import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Ellipsis, PanelLeft, SquarePen, Trash2, X } from 'lucide-react';
import { Composer, Transcript } from './conversation.js';
import { Sidebar } from './sidebar.js';
import { useChat } from './use-chat.js';
import './style.css';

function App() {
  const chat = useChat();
  const { threads, current, select } = chat;
  const id = current?.id ?? '';
  const busy = current?.turns.at(-1)?.status === 'generating';
  const [hidden, hide] = useState(() => localStorage.sidebarHidden === 'true');
  const [dark, setDark] = useState(() => localStorage.dark === 'true');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [editing, edit] = useState('');
  const [deleting, confirm] = useState(false);
  const target = threads.find((t) => t.id === editing);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const draft = drafts[id] ?? '';

  const change = useCallback((text: string) => {
    setDrafts((all) => ({ ...all, [id]: text }));
  }, [id]);
  const choose = useCallback((next: string) => {
    select(next);
    input.current?.focus();
  }, [select]);

  useEffect(() => { localStorage.sidebarHidden = String(hidden); }, [hidden]);
  useEffect(() => {
    localStorage.dark = String(dark);
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);
  useEffect(() => {
    if (editing) {
      dialog.current?.showModal();
      dialog.current?.querySelector('input')?.select();
    }
  }, [editing]);
  useEffect(() => {
    input.current?.focus();
    function key(event: KeyboardEvent) {
      if (dialog.current?.open || (!event.ctrlKey && !event.metaKey)) return;
      switch (event.key.toLowerCase()) {
        case 'b': hide((previous) => !previous); break;
        case 'n': choose(''); break;
        case 'k':
          hide(false);
          requestAnimationFrame(() => search.current?.focus());
          break;
        default: return;
      }
      event.preventDefault();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [choose]);

  async function submit() {
    if (busy) return window.chat.stop(id);
    if (!draft.trim()) return;
    change('');
    input.current?.focus();
    await chat.send(draft.trim());
  }

  const refill = useCallback((question: string) => {
    change(question);
    input.current?.focus();
  }, [change]);

  async function save(title: string) {
    try {
      if (deleting) {
        await chat.remove(editing);
        setDrafts((all) => { const next = { ...all }; delete next[editing]; return next; });
      } else {
        if (!title.trim()) return;
        await chat.rename(editing, title.trim());
      }
      dialog.current?.close();
    } catch {
      chat.setNotice('保存失败，请稍后再试。');
    }
  }

  return <>
    {!hidden && <Sidebar threads={threads} active={id} select={choose} edit={edit}
      close={() => hide(true)} search={search} dark={dark} toggleTheme={() => setDark(!dark)}/>}
    <main>
      <header className="bar">
        {hidden && <>
          <button className="icon" title="显示侧栏 (Ctrl+B)" onClick={() => hide(false)}><PanelLeft/></button>
          <button className="icon" title="新对话 (Ctrl+N)" onClick={() => choose('')}><SquarePen/></button>
        </>}
        <span className="title">{current?.title ?? '新对话'}</span>
        {current && !busy && <button className="icon" title="对话选项" onClick={() => edit(id)}><Ellipsis/></button>}
      </header>
      {chat.notice && <div className="notice" role="alert">{chat.notice}
        <button className="icon" onClick={() => chat.setNotice('')} title="关闭"><X/></button>
      </div>}
      <section className={current ? 'chat' : 'chat start'}>
        {current ? <Transcript key={id} thread={current} refill={refill}/> :
          <h1 className="intro">Haharness</h1>}
        <Composer input={input} empty={!current} value={draft} change={change}
          generating={busy} ready={chat.ready} submit={submit}/>
        {current && <footer>AI 生成的内容可能有误，请核实重要信息。</footer>}
      </section>
    </main>
    <dialog ref={dialog} onClose={() => { edit(''); confirm(false); }}>
      {target && <form onSubmit={(e) => {
        e.preventDefault();
        void save(String(new FormData(e.currentTarget).get('title') ?? ''));
      }}>
        <h2>{deleting ? '删除对话？' : '管理对话'}</h2>
        {deleting ? <p>将从本机删除「{target.title}」及其全部消息，无法撤销。</p> :
          <input name="title" aria-label="对话名称" defaultValue={target.title} maxLength={80} required/>}
        <div className="dialog-actions">
          {!deleting && <button className="danger" type="button" onClick={() => confirm(true)}><Trash2/>删除</button>}
          <button className="cancel" type="button" onClick={() => dialog.current?.close()}>取消</button>
          <button type="submit" className={deleting ? 'confirm' : 'save'}>{deleting ? '确认删除' : '保存'}</button>
        </div>
      </form>}
    </dialog>
  </>;
}

createRoot(document.getElementById('root')!).render(<App/>);
