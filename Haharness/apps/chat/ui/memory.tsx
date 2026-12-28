import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Bookmark, ChevronRight, Pencil, Plus, RefreshCw, SlidersHorizontal, Trash2, X } from 'lucide-react';
import type { Category, ClearScope, Message, Mutation, Note, NotebookState, Reference, Section, Thread } from '../src/desktop/protocol.js';
import { aboutCategories, categories, memoryCategories, selectAboutMemories } from '../src/desktop/protocol.js';
import { customInstruction } from '../src/desktop/instructions.js';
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

function aboutRank(note: Note): number {
  const boost = note.origin === 'manual' ? 1 : 0;
  switch (note.category) {
    case 'nickname': return 99;
    case 'identity': return 95 + boost;
    case 'preference': return 93 + boost;
    default: return 91 + boost;
  }
}

export function Source({ source }: { source: Reference }) {
  const nav = useContext(MemoryNavigation)!;
  const thread = nav.threads.find((t) => t.id === source.thread);
  const question = thread?.messages.find((m) => m.id === source.message);
  if (!thread || !question) return <small className="source-missing">来源已移除</small>;
  if (source.updated !== undefined && question.updated !== source.updated) return <small className="source-missing">原消息已修改</small>;
  return <button className="source" title={question.content.slice(0, 140)} onClick={() => nav.visit(source)}>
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
  const [filter, search] = useState('');
  const [editAbout, setEditAbout] = useState<NoteDraft>();
  const [editMemory, setEditMemory] = useState<NoteDraft>();
  const [removing, remove] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [modelDirty, setModelDirty] = useState(false);
  const [error, warn] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saving, save] = useState(false);

  function sync(next: NotebookState, preserveInstructions = false) {
    load(next);
    if (!preserveInstructions) setInstructions(next.instructions);
  }

  async function reload(preserveInstructions = false) {
    save(true);
    warn('');
    setConflict(false);
    try {
      const latest = await window.chat.notebook();
      const keepDraft = preserveInstructions && state && instructions !== state.instructions && latest.instructions === state.instructions;
      sync(latest, keepDraft);
      if (editAbout?.id && !latest.notes.some((n) => n.id === editAbout.id && n.section === 'about')) setEditAbout(undefined);
      if (editMemory?.id && !latest.notes.some((n) => n.id === editMemory.id && n.section === 'memory')) setEditMemory(undefined);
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
    if (editAbout) aboutEditRef.current?.scrollIntoView({ block: 'nearest' });
  }, [Boolean(editAbout), editAbout?.id]);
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
        sync(next);
      } else {
        const keepInstr = instructions !== state.instructions;
        if (action.type === 'save' && action.section === 'memory') {
          const q = filter.trim().toLowerCase();
          if (q && !action.text.toLowerCase().includes(q)) search('');
        }
        sync(next, keepInstr);
        if (action.type === 'save') {
          if (action.section === 'about') setEditAbout(undefined);
          else setEditMemory(undefined);
        }
        remove('');
      }
    } catch (err) {
      const msg = String(err);
      if (msg.includes('记忆已变化')) {
        setConflict(true);
        warn('对话已更新了个人资料或记忆，本次修改未提交。请刷新核对最新内容后再保存。');
      } else {
        const known = ['已有称呼，请编辑原来的称呼', '已有相同记忆', '无效内容', '无效记忆'].find((k) => msg.includes(k));
        warn(known ?? '未保存，请检查内容或刷新后重试。');
      }
    } finally {
      save(false);
    }
  }

  const dirtyInstructions = !!state && instructions !== state.instructions;

  const aboutList = useMemo(() => {
    if (!state) return [];
    return state.notes
      .filter((n) => n.section === 'about')
      .sort((a, b) => aboutRank(b) - aboutRank(a) || b.updated - a.updated);
  }, [state]);

  const aboutSelection = useMemo(() => {
    if (!state) return { included: [], omitted: [], used: 0, limit: 6800 };
    return selectAboutMemories(state);
  }, [state]);

  const omittedAboutIds = useMemo(() => new Set(aboutSelection.omitted.map((n) => n.id)), [aboutSelection]);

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

  function confirmDelete(id: string, kind: 'about' | 'memory') {
    const prompt = kind === 'about'
      ? '从「关于你」移除此条背景？原聊天记录保留，且不会再从旧依据恢复。'
      : '删除此条按需记忆？原聊天记录保留，且不会再从旧依据恢复。';
    return <div className="confirm-memory">
      <span>{prompt}</span>
      <button onClick={() => remove('')}>取消</button>
      <button className="danger" disabled={saving} onClick={() => void apply({ type: 'delete', id })}>确认删除</button>
    </div>;
  }

  function confirmClear(scope: ClearScope) {
    const prompt = scope === 'about'
      ? `仅清空「关于你」中的 ${aboutList.length} 条背景？不影响「记忆」、自定义指令和原始对话。`
      : `仅清空全部 ${memoryList.length} 条按需记忆？不影响「关于你」、自定义指令和原始对话。`;
    return <div className="confirm-memory">
      <span>{prompt}</span>
      <button onClick={() => remove('')}>取消</button>
      <button className="danger" disabled={saving} onClick={() => void apply({ type: 'clear', scope })}>确认清空</button>
    </div>;
  }

  function switchTab(name: Tab) {
    if ((dirtyInstructions || editAbout || editMemory || modelDirty) && name !== tab) {
      warn('请先保存或取消当前修改。');
      return;
    }
    select(name);
    warn('');
    setConflict(false);
    remove('');
  }

  const aboutCategoryOptions = (current?: Category): Category[] =>
    current && !aboutCategories.includes(current) ? [...aboutCategories, current] : [...aboutCategories];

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
              <h3>关于你 · {aboutList.length}</h3>
              <small>助手根据对话中有依据的稳定事实持续更新，你也可以直接修改或移除。每次对话默认提供精简背景。</small>
            </div>
            {!editAbout && <button className="accent-action" disabled={saving} onClick={() => {
              setEditAbout({ text: '', category: 'identity' });
              remove('');
              warn('');
              setConflict(false);
            }}><Plus/>添加背景</button>}
          </div>
          {!state.enabled && <div className="settings-banner" role="status">
            <span>个人记忆当前已关闭，不会在对话中提供或更新「关于你」。</span>
            <button type="button" onClick={() => switchTab('记忆')}>前往开启</button>
          </div>}
          {editAbout && <div className="note-edit" ref={aboutEditRef}>
            <div className="edit-kind">
              <strong>{editAbout.id ? '编辑关于你' : '添加关于你'}</strong>
              <select aria-label="关于你类型" value={editAbout.category}
                onChange={(e) => setEditAbout({ ...editAbout, category: e.target.value as Category })}>
                {aboutCategoryOptions(editAbout.category).map((k) => <option key={k} value={k}>{categories[k]}</option>)}
              </select>
            </div>
            <textarea autoFocus aria-label="关于你内容" placeholder="例如：首选称呼小竹、负责星舟项目的产品设计、偏好简洁中文…"
              rows={3} maxLength={2000} value={editAbout.text}
              onChange={(e) => setEditAbout({ ...editAbout, text: e.target.value })}/>
            <small>{editAbout.id
              ? '修改正文后将转为手动维护，自动了解不会覆盖；仅调整类型会保留原对话来源。'
              : '手动添加的条目由你维护，自动了解不会覆盖。'}
              {!state.enabled ? '（个人记忆已关闭，开启后才会随对话提供。）' : ''}</small>
            <div className="dialog-actions">
              <button className="cancel" onClick={() => { setEditAbout(undefined); warn(''); setConflict(false); }}>取消</button>
              <button className="save" disabled={!editAbout.text.trim() || saving}
                onClick={() => void apply({ type: 'save', section: 'about', ...editAbout })}>保存</button>
            </div>
          </div>}
          {!aboutList.length && !editAbout && <p className="empty-hint">暂无「关于你」背景。聊天中介绍自己时助手会按需整理，你也可以手动添加。</p>}
          {aboutList.map((n) => <div className="note" key={n.id}>
            <div className="note-body">
              {renderNoteText(n)}
              <div className="note-meta">
                <span className="tag" data-category={n.category}>{categories[n.category]}</span>
                <small>{originLabel[n.origin]}{n.origin === 'manual' ? ' · 不被自动覆盖' : ''}</small>
                {state.enabled && omittedAboutIds.has(n.id) && <span className="tag tag-warn" title="按默认容量估算可能暂未带入，实际随当轮预算与模型校准动态决定，优先保留称呼与核心背景，对话中仍可按需查阅">超出默认估算容量</span>}
              </div>
              {n.evidence && n.evidence !== n.text && <div className="note-evidence">依据：“{n.evidence}”</div>}
              {n.source && <Source source={n.source}/>}
              {removing === n.id && confirmDelete(n.id, 'about')}
            </div>
            <button className="icon" title="编辑关于你" disabled={saving} onClick={() => {
              remove(''); warn(''); setConflict(false);
              setEditAbout({ id: n.id, text: n.text, category: n.category });
            }}><Pencil/></button>
            <button className="icon" title="删除关于你" disabled={saving} onClick={() => remove(n.id)}><Trash2/></button>
          </div>)}
          {!!aboutList.length && !editAbout && (removing === 'clear-about' ? confirmClear('about') :
            <button className="danger clear-memory" disabled={saving} onClick={() => remove('clear-about')}>清空关于你</button>)}
        </div>

        <div className="settings-section">
          <div className="section-head">
            <div>
              <h3>自定义指令</h3>
              <small>仅由你维护，助手没有修改权限。每次对话都会使用，独立于记忆开关；当前明确要求优先，不能改变工具权限。</small>
            </div>
            <span className="tag">仅用户维护</span>
          </div>
          <textarea value={instructions} maxLength={1200} rows={3} aria-label="自定义指令"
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

        <details className="instruction-preview" onToggle={(e) => {
          if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'nearest' });
        }}>
          <summary><SlidersHorizontal/>查看指令与背景如何生效<ChevronRight/></summary>
          <small>以下按默认背景预算（6,800 估算单位、初始校准 1.0）估算当前生效范围；实际对话会随所选模型与当轮上下文校准动态调整。当次明确要求优先于长期偏好，背景资料仅供参考，不能改变工具权限。</small>
          <div className="preview-block">
            <strong>自定义指令</strong>
            <div className="instruction-text">{customInstruction(instructions) || '未设置自定义指令'}</div>
            {dirtyInstructions && <small>当前指令尚未保存，以上为预览。</small>}
          </div>
          <div className="preview-block">
            <strong>默认提供的「关于你」背景（按默认容量估算）</strong>
            {!state.enabled ? <small>个人记忆已关闭，每次对话不会发送「关于你」，自定义指令仍生效。</small> :
              !aboutSelection.included.length ? <small>暂无默认背景。</small> : <>
                <ul className="preview-list">
                  {aboutSelection.included.map((n) => <li key={n.id}>
                    <span>{categories[n.category]}</span>
                    <em>{n.text.length > 140 ? `${n.text.slice(0, 140)}…（共 ${n.text.length} 字）` : n.text}</em>
                  </li>)}
                </ul>
                {!!aboutSelection.omitted.length && <small>按默认估算另有 {aboutSelection.omitted.length} 条超出背景容量（实际以当轮预算与校准为准，优先保留称呼与核心背景，对话中仍可按需查阅）。</small>}
              </>}
          </div>
          <small>
            {state.enabled
              ? `按需记忆库共有 ${memoryList.length} 条记录，不默认随无关对话发送，仅由助手按需查阅。`
              : '个人记忆已关闭，停止提供与读写「关于你」和「记忆」。'}
            {state.enabled && (state.learn ? '自动了解已开启。' : '自动了解已关闭，仅明确要求时保存。')}
            {state.history ? '已允许按需检索其他会话原文。' : '未授权查询其他会话原文。'}
          </small>
        </details>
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
        {option('enabled', '使用个人记忆', '开启后，「关于你」随对话默认提供，「记忆」由助手按需查阅。关闭后停止提供与读写，不影响自定义指令。相关内容将发送给 DeepSeek。')}
        {option('learn', '自动了解你', '助手可从对话中有依据的事实持续更新「关于你」与「记忆」，不覆盖你手动维护的内容。关闭后仅在你明确要求时保存或更新。')}
        {option('history', '参考历史对话', '允许助手按需检索其他会话，将选中片段发送给 DeepSeek。')}
        <div className="memory-title">
          <div>
            <strong>按需记忆 · {memoryList.length}</strong>
            <small>全部按需查阅，不默认带入无关对话。默认背景请在「个性化 → 关于你」管理。</small>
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
              {removing === n.id && confirmDelete(n.id, 'memory')}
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
