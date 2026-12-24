import type { Change, Memory, Stored } from '@haharness/memory';
import { categories, suggestedUsage, type Category } from './protocol.js';
import type { Mutation, Note, NotebookState, Preferences, Reference } from './protocol.js';

const scope = 'local-user';
const defaults: Preferences = { enabled: true, learn: true, history: false, instructions: '' };
const normalize = (text: string) => text.replace(/[\s。，,.!?！？]+/g, '').toLowerCase();

function field(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) throw new Error('无效内容');
  return value.trim();
}

// 旧版只将 about 加入请求。读取时补齐元数据，不重写原文，也不扩大外发范围。
function entry(row: Stored): Note {
  const { kind, origin, source, category, usage } = row.metadata as Pick<Note, 'kind' | 'origin' | 'source'> & Partial<Pick<Note, 'category' | 'usage'>>;
  return { id: row.id, text: row.text, updated: row.updated, kind, origin, ...(source && { source }),
    category: category ?? 'other', usage: usage ?? (kind === 'about' ? 'base' : 'lookup') };
}

function validate(state: NotebookState, note: Note) {
  if (typeof note.category !== 'string' || !Object.hasOwn(categories, note.category) ||
    !['base', 'lookup'].includes(note.usage)) throw new Error('无效的类型或用途');
  const others = state.notes.filter((n) => n.id !== note.id);
  if (note.category === 'nickname' && others.some((n) => n.category === 'nickname'))
    throw new Error('已有称呼，请编辑原来的称呼');
  if (others.some((n) => normalize(n.text) === normalize(note.text))) throw new Error('已有相同记忆');
}

export function aboutText(state: NotebookState) {
  return state.notes.filter((n) => n.kind === 'about').map((n) => n.text).join('\n');
}

export class Notebook {
  constructor(private readonly store: Memory, private readonly chats: Memory) {}

  read(): NotebookState {
    const settings = this.store.query({ scope, id: 'settings' })[0];
    const notes = this.store.query({ scope, kind: 'note' }).map(entry);
    return { ...defaults, revision: '', ...settings?.metadata, notes };
  }

  excluded() {
    return new Set(this.store.query({ scope, kind: 'exclude' }).map((r) => r.id));
  }

  // 只保存需排除的消息标识。删除记忆不会改写用户原始对话。
  private exclusions(old: Note[]): Change[] {
    if (!old.length) return [];
    const ids = new Set(old.map((n) => n.id));
    const excluded = new Set<string>();
    for (const n of old) if (n.source) excluded.add(n.source.message);
    const texts = old.map((n) => normalize(n.text)).filter((s) => s.length >= 3);
    for (const row of this.chats.query({ kind: 'message' })) {
      const used = row.metadata?.usedNotes;
      const text = normalize(row.text);
      if ((Array.isArray(used) && used.some((id) => ids.has(id))) || texts.some((s) => text.includes(s))) {
        excluded.add(row.id);
      }
    }
    return [...excluded].map((id) => ({ put: { scope, id, kind: 'exclude', text: '', source: 'forget' } }));
  }

  private commit(state: NotebookState, removed: Note[], writes: Note[], replace: Note[] = []) {
    const { notes, ...options } = state;
    const changes: Change[] = this.exclusions(removed);
    for (const { id } of replace) changes.push({ remove: { scope, id } });
    for (const { id } of removed) if (!writes.some((n) => n.id === id)) changes.push({ remove: { scope, id } });
    for (const { id, text, updated, ...metadata } of writes) {
      changes.push({ put: { scope, id, text, kind: 'note', source: metadata.origin, metadata }, at: updated });
    }
    changes.push({ put: { scope, id: 'settings', kind: 'preferences', text: '', source: 'local',
      metadata: { ...options, revision: crypto.randomUUID() } } });
    this.store.change(changes);
    return this.read();
  }

  change(revision: string, action: Mutation): NotebookState {
    const state = this.read();
    if (revision !== state.revision) throw new Error('记忆已变化，请重新打开设置');
    const manual = (text: string, kind: Note['kind']): Note =>
      ({ id: crypto.randomUUID(), text, kind, category: 'other', usage: kind === 'about' ? 'base' : 'lookup', origin: 'manual', updated: Date.now() });
    switch (action.type) {
      case 'options': {
        if (typeof action.key !== 'string' || !['enabled', 'learn', 'history'].includes(action.key) || typeof action.value !== 'boolean')
          throw new Error('无效开关');
        state[action.key] = action.value;
        return this.commit(state, [], []);
      }
      case 'personalize': {
        state.instructions = field(action.instructions, 1200);
        const about = field(action.about, 2000);
        if (aboutText(state) === about) return this.commit(state, [], []);
        const old = state.notes.filter((n) => n.kind === 'about');
        const next = about.split('\n').map((s) => s.trim()).filter(Boolean)
          .map((s) => old.find((n) => n.text === s) ?? manual(s, 'about'));
        // 仅重写用户修改过的页面，保留未改行的来源和次序。
        const removed = old.filter((n) => !next.includes(n));
        const existing = new Set(state.notes.filter((n) => n.kind !== 'about').map((n) => normalize(n.text)));
        for (const n of next) {
          if (existing.has(normalize(n.text))) throw new Error('已有相同记忆');
          existing.add(normalize(n.text));
        }
        return this.commit(state, removed, next, old);
      }
      case 'save': {
        const old = state.notes.find((n) => n.id === action.id);
        const text = field(action.text, 2000);
        if (!text || (action.id !== undefined && !old)) throw new Error('无效记忆');
        const category = action.category ?? old?.category ?? 'other';
        const usage = action.usage ?? old?.usage ?? suggestedUsage(category);
        const changed = old && old.text !== text;
        // 只调整分类时保留原始消息与来源。改写内容则改为用户提供的事实。
        const note: Note = { ...(old ?? manual(text, 'saved')), text, category, usage, updated: Date.now(),
          kind: old?.kind === 'about' && usage === 'base' && !changed ? 'about' : 'saved' };
        if (changed) { note.origin = 'manual'; delete note.source; }
        validate(state, note);
        return this.commit(state, changed ? [old] : [], [note]);
      }
      case 'delete':
        return this.commit(state, state.notes.filter((n) => n.id === action.id), []);
      case 'clear':
        return this.commit(state, state.notes, []);
      default: throw new Error('未知操作');
    }
  }

  remember(state: NotebookState, text: string, origin: 'explicit' | 'learned', source: Reference, old?: Note, classification?: Category) {
    if (this.read().revision !== state.revision || !state.enabled || (origin === 'learned' && !state.learn))
      throw new Error('记忆设置已改变');
    const kind = old?.kind ?? 'saved';
    const category = classification ?? old?.category ?? 'other';
    if (state.notes.some((n) => normalize(n.text) === normalize(text))) return;
    if (kind === 'about' && aboutText(state).length + text.length + 1 - (old?.text.length ?? 0) > 2000)
      throw new Error('关于你已满');
    const note: Note = { id: old?.id ?? crypto.randomUUID(), updated: Date.now(), kind, text, origin, source,
      category, usage: old?.usage ?? suggestedUsage(category) };
    validate(state, note);
    this.commit(state, old ? [old] : [], [note]);
    return note;
  }
}
