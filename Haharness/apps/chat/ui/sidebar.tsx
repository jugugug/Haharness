import { useEffect, useRef, useState } from 'react';
import { Clock3, Ellipsis, Moon, PanelLeft, Search, SquarePen, Sun, X } from 'lucide-react';
import type { Thread } from '../src/desktop/protocol.js';

const minWidth = 208;
const maxWidth = () => Math.min(420, window.innerWidth - 420);
const clamp = (size: number) => Math.max(minWidth, Math.min(maxWidth(), size));

export function Sidebar({ threads, active, select, edit, close, search, dark, toggleTheme }: {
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
  const needle = query.trim().toLowerCase();
  const visible = needle ? threads.filter((thread) =>
    thread.title.toLowerCase().includes(needle) ||
    thread.turns.some((t) => t.question.toLowerCase().includes(needle) || t.answer.toLowerCase().includes(needle))
  ) : threads;

  return <aside style={{ width }}>
    <div className="bar side-top">
      <div className="brand">Haharness</div>
      <button className="icon" title="隐藏侧栏 (Ctrl+B)" onClick={close}><PanelLeft/></button>
    </div>
    <div className="nav">
      <button className="nav-row" onClick={() => { setQuery(''); select(''); }}>
        <SquarePen/>新对话<kbd>Ctrl N</kbd>
      </button>
      <label className="nav-row search">
        <Search/><input placeholder="搜索对话" aria-label="搜索对话" ref={search} value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Escape') setQuery(''); }}/>
        {query ? <button className="icon" title="清空搜索" onClick={() => setQuery('')}><X/></button> : <kbd>Ctrl K</kbd>}
      </label>
    </div>
    <div className="history-title">{needle ? '搜索结果' : '历史对话'}</div>
    <div className="history">
      {visible.map(({ id, title, turns }) => {
        const busy = turns.at(-1)?.status === 'generating';
        return <div key={id} className={'row' + (id === active ? ' selected' : '')}>
          <button className="thread" title={title} aria-current={id === active} onClick={() => select(id)}>
            {title}
          </button>
          {busy ? <span className="pulse"/> : <button className="icon" title="管理对话" onClick={() => edit(id)}>
            <Ellipsis/>
          </button>}
        </div>;
      })}
      {!visible.length && <div className="no-history">
        {needle ? <Search/> : <Clock3/>}{needle ? '没有匹配的对话' : '暂无历史对话'}
      </div>}
    </div>
    <button className="nav-row theme" onClick={toggleTheme}>
      {dark ? <Sun/> : <Moon/>}{dark ? '浅色外观' : '深色外观'}
    </button>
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
