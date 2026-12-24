import { useEffect, useRef, useState } from 'react';
import { Archive, Pin, Clock3, Ellipsis, Moon, PanelLeft, Search, Settings, SquarePen, Sun, X } from 'lucide-react';
import type { Thread, Reference } from '../src/desktop/protocol.js';

const minWidth = 208;
const maxWidth = () => Math.min(420, window.innerWidth - 420);
const clamp = (size: number) => Math.max(minWidth, Math.min(maxWidth(), size));

export function Sidebar({ threads, active, select, visit, edit, close, search, dark, toggleTheme, settings }: {
  visit: (ref: Reference, match?: string) => void;
  settings: () => void;
  threads: Thread[]; active: string; select: (id: string) => void;
  edit: (id: string) => void; close: () => void; dark: boolean; toggleTheme: () => void;
  search: React.RefObject<HTMLInputElement | null>;
}) {
  const [width, resize] = useState(() => clamp(Number(localStorage.sidebarWidth) || 260));
  const [query, setQuery] = useState('');
  const dragging = useRef(false);
  useEffect(() => {
    const adjust = () => resize((value) => clamp(value));
    window.addEventListener('resize', adjust);
    return () => window.removeEventListener('resize', adjust);
  }, []);
  const [archive, showArchive] = useState(false);
  const [group, chooseGroup] = useState('');
  const needle = query.trim().toLowerCase();
  const groups = Array.from(new Set(threads.map((t) => t.group).filter(Boolean)));
  const selectedGroup = groups.includes(group) ? group : '';
  const visible = threads.filter((t) => !needle && !!t.archived === archive &&
    (!selectedGroup || selectedGroup === t.group)).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  const hits = needle ? threads.flatMap((thread) => {
    const matches = thread.messages.filter((m) => m.content.toLowerCase().includes(needle) ||
      m.materials?.some((p) => (p.title + ' ' + p.text).toLowerCase().includes(needle)));
    if (!matches.length && thread.title.toLowerCase().includes(needle)) matches.push(thread.messages[0]!);
    return matches.map((message) => {
      const body = [message.content, ...(message.materials ?? []).map((m) => m.title + ' ' + m.text)]
        .find((part) => part.toLowerCase().includes(needle)) ?? thread.title;
      const at = body.toLowerCase().indexOf(needle);
      return { thread, message, snippet: body.slice(Math.max(0, at - 14), at + needle.length + 32) };
    });
  }) : [];

  return <aside style={{ width }}>
    <div className="bar side-top">
      <div className="brand">Haharness</div>
      <button className="icon" title="隐藏侧栏 (Ctrl+B)" onClick={close}><PanelLeft/></button>
    </div>
    <div className="nav">
      <button className="nav-row" onClick={() => { setQuery(''); showArchive(false); chooseGroup(''); select(''); }}>
        <SquarePen/>新对话<kbd>Ctrl N</kbd>
      </button>
      <label className="nav-row search">
        <Search/><input placeholder="搜索对话" aria-label="搜索对话" ref={search} value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Escape') setQuery(''); }}/>
        {query ? <button className="icon" title="清空搜索" onClick={() => setQuery('')}><X/></button> : <kbd>Ctrl K</kbd>}
      </label>
    </div>
    <div className="history-title">
      {needle ? '全部会话 · ' + hits.length + ' 条结果' : <>
        {groups.length ? <select aria-label="筛选分组" value={selectedGroup} onChange={(e) => chooseGroup(e.target.value)}>
          <option value="">{archive ? '已归档' : '全部对话'}</option>
          {groups.map((g) => <option key={g}>{g}</option>)}
        </select> : archive ? '已归档' : '历史对话'}
        <button className="icon" aria-pressed={archive} title={archive ? '返回历史对话' : '查看归档'} onClick={() => showArchive(!archive)}><Archive/></button>
      </>}
    </div>
    <div className="history">
      {hits.map(({ thread, message, snippet }) => <button key={message.id} className="hit" onClick={() => {
        visit({ thread: thread.id, message: message.id }, needle); setQuery('');
      }}><strong>{thread.archived && '已归档 · '}{thread.title}</strong><span>{snippet}</span></button>)}
      {visible.map(({ id, title, messages, pinned, group }) => {
        const busy = messages.at(-1)?.status === 'generating';
        return <div key={id} className={'row' + (id === active ? ' selected' : '')}>
          <button className="thread" title={title} aria-current={id === active} onClick={() => select(id)}>
            {pinned && <Pin/>}{group && <small>{group}</small>}<span>{title}</span>
          </button>
          {busy ? <span className="pulse"/> : <button className="icon" title="管理对话" onClick={() => edit(id)}>
            <Ellipsis/>
          </button>}
        </div>;
      })}
      {!visible.length && !hits.length && <div className="no-history">
        {needle ? <Search/> : <Clock3/>}{needle ? '没有匹配的对话' : '暂无历史对话'}
      </div>}
    </div>
    <div className="side-options">
      <button className="nav-row" onClick={settings}><Settings/>设置</button>
      <button className="icon" title={dark ? '浅色外观' : '深色外观'} onClick={toggleTheme}>
        {dark ? <Sun/> : <Moon/>}
      </button>
    </div>
    <div className="resize" role="separator" aria-orientation="vertical" tabIndex={0} aria-label="调整侧栏宽度"
      aria-valuenow={width} aria-valuemin={minWidth} aria-valuemax={Math.max(minWidth, maxWidth())}
      onPointerDown={(e) => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { if (dragging.current) resize(clamp(e.clientX)); }}
      onLostPointerCapture={() => { dragging.current = false; localStorage.sidebarWidth = String(width); }}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        const next = clamp(width + (e.key === 'ArrowRight' ? 12 : -12));
        resize(next);
        localStorage.sidebarWidth = String(next);
      }}
    />
  </aside>;
}
