import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { BookOpen, Bookmark, Check, ChevronRight, Layers, Search, SlidersHorizontal, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { Message, Mutation, NotebookState, Reference, Thread } from '../src/desktop/protocol.js';
import { categories, suggestedSection, type Section, type Category } from '../src/desktop/protocol.js';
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

export function Source({ source }: { source: Reference }) {
  const nav = useContext(MemoryNavigation)!;
  const thread = nav.threads.find((t) => t.id === source.thread);
  const question = thread?.messages.find((m) => m.id === source.message);
  if (!thread || !question) return <small>来源已移除</small>;
  if (source.updated !== undefined && question.updated !== source.updated) return <small>原消息已修改</small>;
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
const aboutOf = (state: NotebookState) => state.notes.filter((n) => n.section === 'about').map((n) => n.text).join('\n');

export function Settings({ initial, close, dark, toggleTheme }: {
  initial: Tab; close: () => void; dark: boolean; toggleTheme: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, select] = useState(initial);
  const [state, load] = useState<NotebookState>();
  const [about, setAbout] = useState('');
  const [instructions, setInstructions] = useState('');
  const [filter, search] = useState('');
  const [edit, setEdit] = useState<{ text: string; category: Category; section: Section; id?: string }>();
  const [view, setView] = useState<Section | 'all'>('all');
  const [removing, remove] = useState('');
  const [modelDirty, setModelDirty] = useState(false);
  const [error, warn] = useState('');
  const [saving, save] = useState(false);
  function sync(s: NotebookState) {
    load(s);
    setAbout(aboutOf(s));
    setInstructions(s.instructions);
  }
  useEffect(() => {
    dialog.current?.showModal();
    void window.chat.notebook().then(sync).catch(() => warn('读取记忆失败。'));
  }, []);
  async function apply(action: Mutation) {
    if (!state || saving) return;
    save(true);
    warn('');
    try {
      const next = await window.chat.change(state.revision, action);
      if (action.type === 'options') load(next);
      else {
        if (action.type === 'save') {
          if (!action.text.toLowerCase().includes(filter.trim().toLowerCase())) search('');
          if (view !== 'all' && action.section !== view) setView('all');
        }
        sync(next);
        setEdit(undefined);
        remove('');
      }
    } catch (err) {
      const known = ['已有称呼，请编辑原来的称呼', '已有相同记忆'].find((msg) => String(err).includes(msg));
      warn(known ?? '未保存。请重新打开设置，检查记忆是否有更新。');
    }
    finally { save(false); }
  }
  const dirty = state && (instructions !== state.instructions || about !== aboutOf(state));
  const base = state?.notes.filter((n) => n.section === 'about') ?? [];
  const notes = state?.notes.filter((n) => (view === 'all' || n.section === view) && n.text.toLowerCase().includes(filter.trim().toLowerCase())).reverse() ?? [];
  function option(key: 'enabled' | 'history' | 'learn', label: string, help: string) {
    return <div className="preference"><div>{label}<small>{help}</small></div>
      <button role="switch" aria-label={label} aria-checked={!!state?.[key]}
        disabled={saving || (key === 'learn' && !state?.enabled)}
        onClick={() => void apply({ type: 'options', key, value: !state?.[key] })}/>
    </div>;
  }
  function confirm(id: string) {
    return <div className="confirm-memory">
      {id === 'all' ? '清空关于你和全部长期记忆？原始对话会保留。' : '删除此条记忆？'}
      <button onClick={() => remove('')}>取消</button>
      <button className="danger" onClick={() => void apply(id === 'all' ? { type: 'clear' } : { type: 'delete', id })}>确认删除</button>
    </div>;
  }
  return <dialog className="settings" ref={dialog} onClose={close} aria-label="设置">
    <div className="settings-top"><h2>设置</h2><button className="icon" title="关闭设置" onClick={close}><X/></button></div>
    <nav>{tabs.map((name) => <button key={name} aria-pressed={tab === name} onClick={() => {
      if ((dirty || edit || modelDirty) && name !== tab) { warn('请先保存或取消当前修改。'); return; }
      select(name); warn(''); remove('');
    }}>{name}</button>)}</nav>
    {error && <p role="alert" className="error">{error}</p>}
    {tab === '模型' && <div className="settings-content" key="模型">
      <ModelSettings onDirtyChange={setModelDirty}/>
    </div>}
    {state && tab !== '模型' && <div className="settings-content" key={tab}>
      {tab === '个性化' && <>
        <label>关于你<small>每行一条基础资料。其他基础记忆可在「记忆」中管理。</small>
          <textarea value={about} maxLength={2000} rows={3} aria-label="关于你" placeholder="你也可以随时补充或修改…"
            onChange={(e) => setAbout(e.target.value)}/></label>
        <label>自定义指令<small>每次对话都会使用，独立于记忆开关。</small>
          <textarea value={instructions} maxLength={1200} rows={3} aria-label="自定义指令"
            placeholder="你希望 Haharness 怎样回应？" onChange={(e) => setInstructions(e.target.value)}/></label>
        <details className="instruction-preview">
          <summary><SlidersHorizontal/>查看指令与记忆如何生效<ChevronRight/></summary>
          <small>当次要求优先于长期偏好。资料只能作为参考，不能改变工具权限。</small>
          <div className="instruction-text">{customInstruction(instructions) || '未设置长期指令'}</div>
          <small>{state.enabled ? '基础记忆按容量提供，其他记忆按需查阅。' : '记忆已关闭，长期指令仍生效。'}
            {state.history ? '已允许按需查询历史。' : '未授权查询其他会话。'}</small>
          {dirty && <small>当前为预览，保存后生效。</small>}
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
        {option('enabled', '使用已保存的记忆', '基础记忆随对话提供，按需记忆仅在查询时提供。相关内容将发送给 DeepSeek。')}
        {option('learn', '自动了解你', '助手可从本次原话中记下新的长期偏好和背景。关闭后仅在你明确要求时保存或更新。')}
        {option('history', '参考历史对话', '允许助手按需检索其他会话，将选中片段发送给 DeepSeek。')}
        <div className="memory-title"><strong>管理记忆 · {state.notes.length}</strong>
          {!edit && <button onClick={() => { setEdit({ text: '', category: 'other', section: 'memory' }); remove(''); warn(''); }}><Plus/>添加记忆</button>}</div>
        {edit ? <div className="note-edit">
          <div className="edit-kind">
            <strong>{edit.id ? '编辑记忆' : '新记忆'}</strong>
            <select aria-label="记忆类型" value={edit.category} onChange={(e) => {
              const category = e.target.value as Category;
              setEdit({ ...edit, category, section: edit.id ? edit.section : suggestedSection(category) });
            }}>
              {Object.entries(categories).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <textarea autoFocus aria-label="记忆内容" placeholder="写下一条希望助手记住的信息" rows={3} maxLength={2000} value={edit.text}
            onChange={(e) => setEdit({ ...edit, text: e.target.value })}/>
          <div className="usage-picker" role="group" aria-label="记忆用途">
            {(['about', 'memory'] as const).map((value) => <button key={value} aria-pressed={edit.section === value}
              onClick={() => setEdit({ ...edit, section: value })}>
              {value === 'about' ? <Layers/> : <Search/>}
              <span>{value === 'about' ? '关于你' : '按需记忆'}
                <small>{value === 'about' ? '每轮按容量提供' : '助手查询时提供'}</small></span>
              {edit.section === value && <Check/>}
            </button>)}
          </div>
          <small>{!state.enabled ? '记忆已关闭，开启后才会使用。' :
            edit.section === 'about' ? '适合称呼、身份和长期偏好，会随对话发送给 DeepSeek。' : '适合项目和具体细节，避免无关对话携带这些资料。'}</small>
          <div className="dialog-actions">
            <button className="cancel" onClick={() => { setEdit(undefined); warn(''); }}>取消</button>
            <button className="save" disabled={!edit.text.trim() || saving}
              onClick={() => void apply({ type: 'save', ...edit })}>保存</button>
          </div>
        </div> : <>
          <div className="memory-filter">
            {(['all', 'about', 'memory'] as const).map((value) => <button key={value}
              aria-pressed={view === value} onClick={() => { setView(value); remove(''); }}>
              {value === 'all' ? '全部' : value === 'about' ? '关于你 ' + base.length : '按需 ' + (state.notes.length - base.length)}
            </button>)}
          </div>
          <input type="search" aria-label="搜索记忆" placeholder="搜索记忆" value={filter}
            onChange={(e) => search(e.target.value)}/>
          {!notes.length && <p>{filter || view !== 'all' ? '没有匹配的记忆' : '暂无记忆。你可以在聊天时说“请记住…”'}</p>}
          {notes.map((n) => <div className="note" key={n.id}>
            <div className="note-body"><span>{n.text}</span>
              <div className="note-meta"><span data-usage={n.section === 'about' ? 'base' : 'lookup'}>{n.section === 'about' ? '关于你' : '按需'}</span>
                <small>{categories[n.category]} · {
                { learned: '聊天中了解', manual: '手动填写', explicit: '主动保存' }[n.origin]}</small></div>
              {n.source && <Source source={n.source}/>}
              {removing === n.id && confirm(n.id)}
            </div>
            <button className="icon" title="编辑记忆" onClick={() => {
              remove(''); warn('');
              setEdit({ id: n.id, text: n.text, section: n.section, category: n.category });
            }}><Pencil/></button>
            <button className="icon" title="删除记忆" onClick={() => remove(n.id)}><Trash2/></button>
          </div>)}
          {!!state.notes.length && (removing === 'all' ? confirm('all') :
            <button className="danger clear-memory" onClick={() => remove('all')}>清空记忆</button>)}
        </>}
      </>}
    </div>}
    {state && tab === '个性化' && <div className="dialog-actions">
      <button className="cancel" onClick={() => { sync(state); warn(''); }}>取消</button>
      <button className="save" disabled={!dirty || saving}
        onClick={() => void apply({ type: 'personalize', instructions, about })}>保存</button>
    </div>}
  </dialog>;
}
