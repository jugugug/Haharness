import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Bookmark, ChevronRight, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import type { Category, ClearScope, Message, Mutation, Note, NotebookState, Reference, Section, Thread } from '../src/desktop/protocol.js';
import { categories, memoryCategories } from '../src/desktop/protocol.js';
import { ModelSettings } from './model-settings.js';
import './memory.css';

type Tab = '个性化' | '记忆' | '模型' | '通用';
interface Navigation {
  threads: Thread[];
  open: (tab: Tab) => void;
  visit: (ref: Reference) => void;
}
export const MemoryNavigation = createContext<Navigation | null>(null);

const originLabel: Record<Note['origin'], string> = {
  manual: '手动维护',
  learned: '助手整理',
  explicit: '主动保存',
};

export function Source({ source }: { source: Reference }) {
  const nav = useContext(MemoryNavigation)!;
  const thread = nav.threads.find((t) => t.id === source.thread);
  const idx = thread?.messages.findIndex((m) => m.id === source.message) ?? -1;
  const question = idx >= 0 ? thread?.messages[idx] : undefined;
  if (!thread || !question) return <small className="source-missing">来源已移除</small>;
  if (source.updated !== undefined && question.updated !== source.updated) return <small className="source-missing">原消息已修改</small>;
  const revText = source.revision
    ? thread.messages[idx + 1]?.revisions?.find((r) => r.id === source.revision)?.text
    : undefined;
  return <button className="source" title={(revText ?? question.content).slice(0, 140)} onClick={() => nav.visit(source)}>
    <BookOpen/><span>{thread.title}</span><ChevronRight/>
  </button>;
}

export function MemoryInfo({ reply }: { reply: Message }) {
  const nav = useContext(MemoryNavigation)!;
  const [undo, setUndo] = useState<Record<string, string>>({});
  const changes: { label: string; added?: string; section?: Section; forgotten?: boolean }[] =
    reply.memoryChanges ?? (reply.memoryEvent ? [{ label: reply.memoryEvent, ...(reply.addedNote && { added: reply.addedNote }) }] : []);
  const references = reply.evidence ? [] : reply.references ?? [];
  async function revert(id: string) {
    const feedback = (message: string) => setUndo((previous) => ({ ...previous, [id]: message }));
    try {
      const state = await window.chat.notebook();
      const note = state.notes.find((n) => n.id === id);
      if (!note || note.source?.message !== reply.parent || note.updated > reply.updated) {
        feedback('记忆已变化');
        return;
      }
      await window.chat.change(state.revision, { type: 'delete', id });
      feedback('已撤销');
    } catch { feedback('未能撤销'); }
  }
  if (!reply.memoryEvent && !references.length) return null;
  return <div className="memory-info">
    {changes.map(({ label, added, section }, i) => <div key={i} className="memory-event">
      <Bookmark/>{(added && undo[added]) || label}
      <button onClick={() => nav.open(section === 'about' || label.includes('关于你') ? '个性化' : '记忆')}>查看</button>
      {added && !undo[added] && <button disabled={reply.status === 'generating'} onClick={() => void revert(added)}>撤销</button>}
    </div>)}
    {!!references.length && <details>
      <summary>历史关联记录 · {new Set(references.map((r) => r.thread)).size} 个历史对话</summary>
      {references.map((r) => <Source key={r.message} source={r}/>)}
    </details>}
  </div>;
}

const tabs: Tab[] = ['个性化', '记忆', '模型', '通用'];
const shortcuts = [
  ['新对话', 'Ctrl', 'N'], ['搜索对话', 'Ctrl', 'K'], ['显示或隐藏侧栏', 'Ctrl', 'B'],
  ['发送消息', 'Enter'], ['输入时换行', 'Shift', 'Enter'], ['空输入框中调出上次提问', '↑'],
] as const;

interface NoteDraft {
  id?: string;
  text: string;
  category: Category;
}

export function Settings({ initial, close, dark, toggleTheme }: {
  initial: Tab; close: () => void; dark: boolean; toggleTheme: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const aboutEditRef = useRef<HTMLDivElement>(null);
  const memoryEditRef = useRef<HTMLDivElement>(null);
  const [tab, select] = useState(initial);
  const [state, load] = useState<NotebookState>();
  const [instructions, setInstructions] = useState('');
  const [editingAbout, setEditingAbout] = useState(false);
  const [aboutDraft, setAboutDraft] = useState('');
  const [filter, search] = useState('');
  const [editMemory, setEditMemory] = useState<NoteDraft>();
  const [removing, remove] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [modelDirty, setModelDirty] = useState(false);
  const [error, warn] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saving, save] = useState(false);

  function sync(next: NotebookState, options: { preserveInstructions?: boolean; preserveAbout?: boolean } = {}) {
    load(next);
    if (!options.preserveInstructions) setInstructions(next.instructions);
    if (!options.preserveAbout) setAboutDraft(next.about);
  }

  async function reload(preserveDrafts = false) {
    save(true);
    warn('');
    setConflict(false);
    try {
      const latest = await window.chat.notebook();
      const keepInstr = preserveDrafts && !!state && instructions !== state.instructions && latest.instructions === state.instructions;
      const keepAbout = preserveDrafts && editingAbout;
      sync(latest, { preserveInstructions: keepInstr, preserveAbout: keepAbout });
      if (editMemory?.id && !latest.notes.some((n) => n.id === editMemory.id)) setEditMemory(undefined);
      remove('');
    } catch {
      warn('读取个人资料与记忆失败。');
    } finally {
      save(false);
    }
  }

  useEffect(() => {
    dialog.current?.showModal();
    void window.chat.notebook().then((s) => sync(s)).catch(() => warn('读取个人资料与记忆失败。'));
  }, []);
  useEffect(() => {
    if (editingAbout) aboutEditRef.current?.scrollIntoView({ block: 'nearest' });
  }, [editingAbout]);
  useEffect(() => {
    if (editMemory) memoryEditRef.current?.scrollIntoView({ block: 'nearest' });
  }, [Boolean(editMemory), editMemory?.id]);

  async function apply(action: Mutation) {
    if (!state || saving) return;
    save(true);
    warn('');
    setConflict(false);
    try {
      const next = await window.chat.change(state.revision, action);
      if (action.type === 'options') {
        load(next);
      } else if (action.type === 'instructions') {
        sync(next, { preserveAbout: editingAbout });
      } else if (action.type === 'about') {
        const keepInstr = instructions !== state.instructions;
        sync(next, { preserveInstructions: keepInstr });
        setEditingAbout(false);
        remove('');
      } else {
        const keepInstr = instructions !== state.instructions;
        const keepAbout = editingAbout && action.type !== 'clear';
        if (action.type === 'save') {
          const q = filter.trim().toLowerCase();
          if (q && !action.text.toLowerCase().includes(q)) search('');
        }
        sync(next, { preserveInstructions: keepInstr, preserveAbout: keepAbout });
        if (action.type === 'save') setEditMemory(undefined);
        if (action.type === 'clear' && (action.scope === 'about' || action.scope === 'all' || !action.scope)) {
          setEditingAbout(false);
        }
        remove('');
      }
    } catch (err) {
      const msg = String(err);
      if (msg.includes('记忆已变化')) {
        setConflict(true);
        warn('对话已更新了个人资料或记忆，本次修改未提交。请刷新核对最新内容后再保存。');
      } else {
        const known = ['已有相同记忆', '无效内容', '无效记忆'].find((k) => msg.includes(k));
        warn(known ?? '未保存，请检查内容或刷新后重试。');
      }
    } finally {
      save(false);
    }
  }

  const dirtyInstructions = !!state && instructions !== state.instructions;
  const normalizedAboutDraft = aboutDraft.replace(/\r\n?/g, '\n').trim();
  const hasAbout = !!state && state.about.trim().length > 0;
  const dirtyAbout = editingAbout && !!state && normalizedAboutDraft !== state.about.trim();

  const aboutParagraphs = useMemo(() => {
    if (!state?.about.trim()) return [];
    return state.about.trim().split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  }, [state?.about]);

  const memoryList = useMemo(() => {
    if (!state) return [];
    return state.notes.filter((n) => n.section === 'memory').reverse();
  }, [state]);

  const filteredMemories = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return memoryList;
    return memoryList.filter((n) =>
      n.text.toLowerCase().includes(q) ||
      categories[n.category].toLowerCase().includes(q));
  }, [memoryList, filter]);

  function startEditAbout() {
    if (!state) return;
    setAboutDraft(state.about);
    setEditingAbout(true);
    remove('');
    warn('');
    setConflict(false);
  }

  function cancelEditAbout() {
    setEditingAbout(false);
    setAboutDraft(state?.about ?? '');
    remove('');
    warn('');
    setConflict(false);
  }

  function submitAbout() {
    if (!state || saving) return;
    if (!normalizedAboutDraft && hasAbout) {
      remove('clear-about');
      return;
    }
    if (normalizedAboutDraft === state.about.trim()) {
      setEditingAbout(false);
      remove('');
      return;
    }
    void apply({ type: 'about', about: aboutDraft });
  }

  function option(key: 'enabled' | 'history' | 'learn', label: string, help: string) {
    return <div className="preference">
      <div>{label}<small>{help}</small></div>
      <button role="switch" aria-label={label} aria-checked={!!state?.[key]}
        disabled={saving || (key === 'learn' && !state?.enabled)}
        onClick={() => void apply({ type: 'options', key, value: !state?.[key] })}/>
    </div>;
  }

  function renderNoteText(n: Note) {
    const isLong = n.text.length > 180 || n.text.split('\n').length > 4;
    const isOpen = !!expanded[n.id];
    return <>
      <span className={'note-text' + (isLong && !isOpen ? ' clamped' : '')}>{n.text}</span>
      {isLong && <button type="button" className="expand-note"
        onClick={() => setExpanded((all) => ({ ...all, [n.id]: !isOpen }))}>
        {isOpen ? '收起' : `展开全文（${n.text.length} 字）`}
      </button>}
    </>;
  }

  function confirmDelete(id: string) {
    return <div className="confirm-memory">
      <span>删除此条按需记忆？原聊天记录保留，且不会再从旧依据恢复。</span>
      <button onClick={() => remove('')}>取消</button>
      <button className="danger" disabled={saving} onClick={() => void apply({ type: 'delete', id })}>确认删除</button>
    </div>;
  }

  function confirmClear(scope: ClearScope) {
    const prompt = scope === 'about'
      ? '仅清空「关于你」简介？不影响自定义指令、按需记忆和原始对话。'
      : `仅清空全部 ${memoryList.length} 条按需记忆？不影响「关于你」、自定义指令和原始对话。`;
    return <div className="confirm-memory">
      <span>{prompt}</span>
      <button onClick={() => remove('')}>取消</button>
      <button className="danger" disabled={saving} onClick={() => void apply({ type: 'clear', scope })}>确认清空</button>
    </div>;
  }

  function switchTab(name: Tab) {
    if ((dirtyInstructions || editingAbout || editMemory || modelDirty) && name !== tab) {
      warn('请先保存或取消当前修改。');
      return;
    }
    select(name);
    warn('');
    setConflict(false);
    remove('');
  }

  const memoryCategoryOptions = (current?: Category): Category[] =>
    current && !memoryCategories.includes(current) ? [...memoryCategories, current] : [...memoryCategories];

  return <dialog className="settings" ref={dialog} onClose={close} aria-label="设置">
    <div className="settings-top">
      <h2>设置</h2>
      <button className="icon" title="关闭设置" onClick={close}><X/></button>
    </div>
    <nav>{tabs.map((name) => <button key={name} aria-pressed={tab === name} onClick={() => switchTab(name)}>{name}</button>)}</nav>
    {error && <div role="alert" className="settings-alert">
      <span>{error}</span>
      {conflict && <button type="button" className="refresh-conflict" disabled={saving} onClick={() => void reload(true)}>
        <RefreshCw/>刷新最新内容
      </button>}
    </div>}
    {tab === '模型' && <div className="settings-content" key="模型">
      <ModelSettings onDirtyChange={setModelDirty}/>
    </div>}
    {state && tab !== '模型' && <div className="settings-content" key={tab}>
      {tab === '个性化' && <>
        <div className="settings-section">
          <div className="section-head">
            <div>
              <h3>关于你</h3>
              <small>助手会通过对话逐渐了解你，你也可以随时修改。</small>
            </div>
            {!editingAbout && hasAbout && <button className="accent-action" disabled={saving} onClick={startEditAbout}>
              <Pencil/>编辑
            </button>}
          </div>
          {!state.enabled && <div className="settings-banner" role="status">
            <span>个人记忆当前已关闭，不会在对话中提供或更新「关于你」。</span>
            <button type="button" onClick={() => switchTab('记忆')}>前往开启</button>
          </div>}
          {editingAbout ? <div className="about-editor" ref={aboutEditRef}>
            <textarea autoFocus aria-label="关于你" placeholder="写下希望助手了解的背景、工作方向或稳定偏好…"
              rows={6} maxLength={Math.max(12000, state.about.length + 2000)} value={aboutDraft}
              onChange={(e) => { setAboutDraft(e.target.value); if (removing === 'clear-about') remove(''); }}/>
            {removing === 'clear-about' && confirmClear('about')}
            <div className="about-editor-footer">
              <small>{!state.enabled ? '个人记忆已关闭，开启后才会随对话提供。' : '修改后会尊重你的内容，后续对话中助手仍可继续补充新信息。'}</small>
              <div className="instruction-actions">
                <button className="cancel" disabled={saving} onClick={cancelEditAbout}>取消</button>
                <button className="save" disabled={saving || (!hasAbout && !normalizedAboutDraft) || (!dirtyAbout && hasAbout)}
                  onClick={submitAbout}>保存</button>
              </div>
            </div>
          </div> : hasAbout ? <>
            <div className="about-bio" role="region" aria-label="关于你简介">
              {aboutParagraphs.map((para, i) => <p key={i}>{para}</p>)}
            </div>
            {removing === 'clear-about' ? confirmClear('about') : <div className="about-footer">
              <button className="danger clear-memory" disabled={saving} onClick={() => remove('clear-about')}>清空简介</button>
            </div>}
          </> : <div className="about-empty">
            <p>还没有关于你的简介。聊天时助手会逐渐了解你，也可以主动填写。</p>
            <button className="accent-action" disabled={saving} onClick={startEditAbout}>
              <Pencil/>填写简介
            </button>
          </div>}
        </div>

        <div className="settings-section">
          <div className="section-head">
            <div>
              <h3>自定义指令</h3>
              <small>仅由你维护，助手不会修改。每次对话均生效，本轮要求优先。</small>
            </div>
            <span className="tag">仅用户维护</span>
          </div>
          <textarea value={instructions} maxLength={1200} rows={4} aria-label="自定义指令"
            placeholder="你希望 Haharness 怎样回应？例如：默认先给结论、使用简洁中文"
            onChange={(e) => setInstructions(e.target.value)}/>
          <div className="instruction-footer">
            <small className="char-count">{instructions.length} / 1200</small>
            <div className="instruction-actions">
              {dirtyInstructions && <button className="cancel" disabled={saving}
                onClick={() => { setInstructions(state.instructions); warn(''); setConflict(false); }}>取消</button>}
              <button className="save" disabled={!dirtyInstructions || saving}
                onClick={() => void apply({ type: 'instructions', instructions })}>保存指令</button>
            </div>
          </div>
        </div>
      </>}
      {tab === '通用' && <>
        <div className="preference">
          <div>深色外观<small>也可以从窗口顶栏切换，选择会保存在本机。</small></div>
          <button role="switch" aria-label="深色外观" aria-checked={dark} onClick={toggleTheme}/>
        </div>
        <h3>键盘快捷键</h3>
        <dl className="shortcuts">{shortcuts.map(([name, ...keys]) =>
          <div key={name}><dt>{name}</dt><dd>{keys.map((key) => <kbd key={key}>{key}</kbd>)}</dd></div>
        )}</dl>
      </>}
      {tab === '记忆' && <>
        {option('enabled', '使用个人记忆', '开启后，「关于你」简介随对话默认提供，「记忆」由助手按需查阅。关闭后停止提供与读写，不影响自定义指令。相关内容将发送给 DeepSeek。')}
        {option('learn', '自动了解你', '助手会在对话中持续维护「关于你」简介并按需记录具体信息，尊重你手动修改的内容。关闭后仅在你明确要求时保存或更新。')}
        {option('history', '参考历史对话', '允许助手按需检索其他会话，将选中片段发送给 DeepSeek。')}
        <div className="memory-title">
          <div>
            <strong>按需记忆 · {memoryList.length}</strong>
            <small>保存的具体信息全部按需查阅，不默认带入无关对话。整体个人简介请在「个性化 → 关于你」查看或修改。</small>
          </div>
          {!editMemory && <button className="accent-action" disabled={saving} onClick={() => {
            setEditMemory({ text: '', category: 'project' });
            remove('');
            warn('');
            setConflict(false);
          }}><Plus/>添加记忆</button>}
        </div>
        {editMemory ? <div className="note-edit" ref={memoryEditRef}>
          <div className="edit-kind">
            <strong>{editMemory.id ? '编辑记忆' : '新记忆'}</strong>
            <select aria-label="记忆类型" value={editMemory.category}
              onChange={(e) => setEditMemory({ ...editMemory, category: e.target.value as Category })}>
              {memoryCategoryOptions(editMemory.category).map((k) => <option key={k} value={k}>{categories[k]}</option>)}
            </select>
          </div>
          <textarea autoFocus aria-label="记忆内容" placeholder="写下一条希望助手按需查阅的具体事实，例如项目代号、设备配置…"
            rows={3} maxLength={2000} value={editMemory.text}
            onChange={(e) => setEditMemory({ ...editMemory, text: e.target.value })}/>
          <small>{!state.enabled
            ? '个人记忆已关闭，开启后助手才可按需查阅。'
            : '此处保存的记忆全部按需查阅，不会默认发给无关对话。'}</small>
          <div className="dialog-actions">
            <button className="cancel" onClick={() => { setEditMemory(undefined); warn(''); setConflict(false); }}>取消</button>
            <button className="save" disabled={!editMemory.text.trim() || saving}
              onClick={() => void apply({ type: 'save', section: 'memory', ...editMemory })}>保存</button>
          </div>
        </div> : <>
          <input type="search" aria-label="搜索记忆" placeholder="搜索按需记忆" value={filter}
            onChange={(e) => search(e.target.value)}/>
          {!filteredMemories.length && <p className="empty-hint">
            {filter ? '没有匹配的记忆' : '暂无按需记忆。可以在聊天时说“请记住，项目代号是…”，或点击上方手动添加。'}
          </p>}
          {filteredMemories.map((n) => <div className="note" key={n.id}>
            <div className="note-body">
              {renderNoteText(n)}
              <div className="note-meta">
                <span className="tag">{categories[n.category]}</span>
                <small>{originLabel[n.origin]}</small>
              </div>
              {n.evidence && n.evidence !== n.text && <div className="note-evidence">依据：“{n.evidence}”</div>}
              {n.source && <Source source={n.source}/>}
              {removing === n.id && confirmDelete(n.id)}
            </div>
            <button className="icon" title="编辑记忆" disabled={saving} onClick={() => {
              remove(''); warn(''); setConflict(false);
              setEditMemory({ id: n.id, text: n.text, category: n.category });
            }}><Pencil/></button>
            <button className="icon" title="删除记忆" disabled={saving} onClick={() => remove(n.id)}><Trash2/></button>
          </div>)}
          {!!memoryList.length && (removing === 'clear-memory' ? confirmClear('memory') :
            <button className="danger clear-memory" disabled={saving} onClick={() => remove('clear-memory')}>清空记忆</button>)}
        </>}
      </>}
    </div>}
  </dialog>;
}
