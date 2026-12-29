import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, Pin, Ellipsis, Search, Settings, SquarePen, X } from 'lucide-react';
import { revisionsOf, type Thread, type Reference } from '../src/desktop/protocol.js';

const minWidth = 208;
const maxWidth = () => Math.min(420, window.innerWidth - 420);
const clamp = (size: number) => Math.max(minWidth, Math.min(maxWidth(), size));

const compactLayout = window.matchMedia('(max-width: 760px)');

// 窄窗临时展开的导航不覆盖桌面的收放偏好。
export function useSidebar() {
  const [hidden, hide] = useState(() => localStorage.sidebarHidden === 'true');
  const [compact, setCompact] = useState(compactLayout.matches);
  const [drawer, setDrawer] = useState(false);
  useEffect(() => { localStorage.sidebarHidden = String(hidden); }, [hidden]);
  useEffect(() => {
    const adjust = () => {
      setCompact(compactLayout.matches);
      setDrawer(false);
    };
    compactLayout.addEventListener('change', adjust);
    return () => compactLayout.removeEventListener('change', adjust);
  }, []);
  const toggle = useCallback(() => compact ? setDrawer((v) => !v) : hide((v) => !v), [compact]);
  const showSearch = useCallback(() => compact ? setDrawer(true) : hide(false), [compact]);
  const dismiss = useCallback(() => setDrawer(false), []);
  return { visible: compact ? drawer : !hidden, drawer, toggle, showSearch, dismiss };
}

function preferredWidth() {
  return clamp(Number(localStorage.sidebarWidth) || Math.round(Math.min(274, Math.max(226, window.innerWidth * .19))));
}

export function Sidebar({ threads, active, menuOpenId, select, visit, openMenu, search, settings }: {
  visit: (ref: Reference, match?: string) => void;
  settings: () => void;
  threads: Thread[]; active: string; menuOpenId?: string | undefined; select: (id: string) => void;
  openMenu: (id: string, anchor: HTMLButtonElement) => void;
  search: React.RefObject<HTMLInputElement | null>;
}) {
  const [width, resize] = useState(preferredWidth);
  const [query, setQuery] = useState('');
  const dragging = useRef(false);
  useEffect(() => {
    const adjust = () => resize(preferredWidth());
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
    const partsOf = (m: Thread['messages'][number]) => [
      m.content,
      ...(m.materials ?? []).map((p) => p.title + ' ' + p.text),
      ...revisionsOf(m).flatMap((r) => [
        r.text,
        ...(r.before ? [r.before] : []),
        ...(r.materials ?? []).map((p) => p.title + ' ' + p.text),
      ]),
    ];
    const matches = thread.messages.filter((m) => partsOf(m).some((part) => part.toLowerCase().includes(needle)));
    if (!matches.length && thread.title.toLowerCase().includes(needle)) matches.push(thread.messages[0]!);
    return matches.map((message) => {
      const body = partsOf(message).find((part) => part.toLowerCase().includes(needle)) ?? thread.title;
      const at = body.toLowerCase().indexOf(needle);
      return { thread, message, snippet: body.slice(Math.max(0, at - 14), at + needle.length + 32) };
    });
  }) : [];

  return <aside id="sidebar" style={{ width }}>
    <div className="nav">
      <button className="nav-row" onClick={() => { setQuery(''); showArchive(false); chooseGroup(''); select(''); }}>
        <SquarePen/>新对话
      </button>
      <label className="nav-row search">
        <Search/><input placeholder="搜索对话" aria-label="搜索对话" ref={search} value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
              setQuery('');
              event.stopPropagation();
            }
          }}/>
        {query && <button className="icon" title="清空搜索" onClick={() => setQuery('')}><X/></button>}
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
        return <div key={id} className={'row' + (id === active ? ' selected' : '') + (menuOpenId === id ? ' menu-open' : '')}>
          <button className="thread" title={title} aria-current={id === active} onClick={() => select(id)}>
            {pinned && <Pin/>}{group && <small>{group}</small>}<span>{title}</span>
          </button>
          {busy ? <span className="pulse"/> : <button className="icon" title="管理对话"
            aria-haspopup="menu" aria-expanded={menuOpenId === id}
            onClick={(e) => openMenu(id, e.currentTarget)}>
            <Ellipsis/>
          </button>}
        </div>;
      })}
      {needle && !hits.length && <div className="no-history">
        <Search/>没有匹配的对话
      </div>}
    </div>
    <button className="nav-row side-options" onClick={settings}><Settings/>设置</button>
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
