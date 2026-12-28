import type { Change, Memory, Stored } from './index.js';
import { categories, suggestedSection, type Category, type ClearScope, type Mutation, type Note, type NotebookState, type Preferences, type Reference, type Section } from './personal.js';

const scope = 'local-user';
export const MEMORY_SCHEMA_VERSION = 3;
const defaults: Preferences = { enabled: true, learn: true, history: false, instructions: '' };
const validOrigins = new Set<Note['origin']>(['manual', 'explicit', 'learned']);
const validSections = new Set<Section>(['about', 'memory']);

export const normalizeNote = (text: string) => text.replace(/[\s。，,.!?！？]+/g, '').toLowerCase();

function field(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) throw new Error('无效内容');
  return value.trim();
}

function isReference(value: unknown): value is Reference {
  if (!value || typeof value !== 'object') return false;
  const ref = value as Record<string, unknown>;
  return typeof ref.thread === 'string' && ref.thread.length > 0 &&
    typeof ref.message === 'string' && ref.message.length > 0 &&
    (ref.updated === undefined || (typeof ref.updated === 'number' && Number.isFinite(ref.updated)));
}

function legacySection(meta: Record<string, unknown>): Section {
  if (typeof meta.section === 'string' && validSections.has(meta.section as Section)) {
    return meta.section as Section;
  }
  if (meta.usage === 'base') return 'about';
  if (meta.usage === 'lookup') return 'memory';
  // Memory 1.0 无 usage 字段：仅原 about 随请求提供，其余保持按需，绝不扩大外发范围。
  return meta.kind === 'about' ? 'about' : 'memory';
}

function decodeNote(row: Stored): Note {
  const raw = row.metadata;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('无法读取损坏的记忆记录');
  const meta = raw as Record<string, unknown>;
  const section = legacySection(meta);
  const category: Category = typeof meta.category === 'string' && Object.hasOwn(categories, meta.category)
    ? meta.category as Category
    : 'other';
  const origin: Note['origin'] = typeof meta.origin === 'string' && validOrigins.has(meta.origin as Note['origin'])
    ? meta.origin as Note['origin']
    : validOrigins.has(row.source as Note['origin']) ? row.source as Note['origin'] : 'manual';
  const evidence = typeof meta.evidence === 'string' && meta.evidence.trim() ? meta.evidence.trim() : undefined;
  const source = isReference(meta.source) ? meta.source : undefined;
  return {
    id: row.id,
    section,
    category,
    text: row.text,
    ...(evidence && { evidence }),
    origin,
    ...(source && { source }),
    updated: row.updated,
  };
}

function noteMetadata(note: Note): Record<string, unknown> {
  return {
    section: note.section,
    category: note.category,
    origin: note.origin,
    ...(note.evidence && { evidence: note.evidence }),
    ...(note.source && { source: note.source }),
  };
}

function comparePriority(a: Note, b: Note): number {
  const manualDiff = Number(b.origin === 'manual') - Number(a.origin === 'manual');
  if (manualDiff) return manualDiff;
  const timeDiff = b.updated - a.updated;
  if (timeDiff) return timeDiff;
  const explicitDiff = Number(b.origin === 'explicit') - Number(a.origin === 'explicit');
  if (explicitDiff) return explicitDiff;
  return a.id.localeCompare(b.id);
}

function validate(state: NotebookState, note: Note) {
  if (!validSections.has(note.section) || typeof note.category !== 'string' || !Object.hasOwn(categories, note.category)) {
    throw new Error('无效的分区或类型');
  }
  const others = state.notes.filter((n) => n.id !== note.id);
  // 首选称呼唯一性仅约束「关于你」；原按需记忆（如旧库手动改为按需的称呼）不阻塞「关于你」。
  if (note.section === 'about' && note.category === 'nickname' &&
      others.some((n) => n.section === 'about' && n.category === 'nickname')) {
    throw new Error('已有称呼，请编辑原来的称呼');
  }
  if (others.some((n) => normalizeNote(n.text) === normalizeNote(note.text))) {
    throw new Error('已有相同记忆');
  }
}

export function aboutNotes(state: Pick<NotebookState, 'notes'>) {
  return state.notes.filter((n) => n.section === 'about');
}

export function memoryNotes(state: Pick<NotebookState, 'notes'>) {
  return state.notes.filter((n) => n.section === 'memory');
}

export function aboutText(state: Pick<NotebookState, 'notes'>) {
  return aboutNotes(state).map((n) => n.text).join('\n');
}

export interface RememberInput {
  text: string;
  evidence?: string | undefined;
  origin: 'explicit' | 'learned';
  source: Reference;
  old?: Note | undefined;
  section?: Section | undefined;
  category?: Category | undefined;
}

export class Notebook {
  constructor(
    private readonly store: Memory,
    private readonly related: (removed: readonly Note[]) => Iterable<string> = () => [],
  ) {
    this.migrate();
  }

  /**
   * 将旧版（Memory 1.0 / 2.0）个人资料原子幂等升级至 Memory 3.0：
   * - 旧基础资料（usage=base 或无 usage 且 kind=about）统一纳入「关于你」（section='about'）
   * - 旧按需资料（usage=lookup 或无 usage 且 kind!=about）严格留在「记忆」（section='memory'），绝不扩大外发
   * - 冲突的首选称呼按「手改优先 > 最新更新 > 明确要求」选出唯一留在「关于你」，其余降级保留在「记忆」不丢记录
   * - 全新空库不写库，保留 revision=''；已升级库零写库，完全幂等
   * - 整批通过 store.change（SAVEPOINT）原子提交，中断或出错时完整回滚
   */
  private migrate() {
    const settingsRow = this.store.query({ scope, id: 'settings' })[0];
    const rawNotes = this.store.query({ scope, kind: 'note' });
    if (!settingsRow && !rawNotes.length) return;
    const rawSettings = (settingsRow?.metadata ?? {}) as Record<string, unknown>;
    const currentVersion = typeof rawSettings.schemaVersion === 'number' ? rawSettings.schemaVersion : 0;
    const notesNeedUpgrade = rawNotes.some((row) => {
      const m = row.metadata as Record<string, unknown> | undefined;
      return !m || typeof m !== 'object' || Array.isArray(m) ||
        !validSections.has(m.section as Section) || 'usage' in m || 'kind' in m;
    });
    if (currentVersion >= MEMORY_SCHEMA_VERSION && !notesNeedUpgrade) return;

    const decoded = rawNotes.map(decodeNote);

    // 1. 若异常旧库中存在规范化文本完全相同的重复记录，确定性合并去重（保留最高优先级且不扩大默认外发范围）。
    const byKey = new Map<string, Note[]>();
    for (const note of decoded) {
      const key = normalizeNote(note.text);
      const group = byKey.get(key);
      if (group) group.push(note);
      else byKey.set(key, [note]);
    }
    const deduped: Note[] = [];
    const removedIds: string[] = [];
    for (const group of byKey.values()) {
      if (group.length === 1) {
        deduped.push(group[0]!);
        continue;
      }
      // 保留已在 about 中的记录（原本就在默认请求里），同区按手改 > 最新 > 明确优先。
      const sorted = [...group].sort((a, b) =>
        Number(b.section === 'about') - Number(a.section === 'about') || comparePriority(a, b));
      const winner = { ...sorted[0]! };
      if (!winner.source && winner.origin !== 'manual') {
        const donor = sorted.find((n) => n.source);
        if (donor?.source) winner.source = donor.source;
      }
      deduped.push(winner);
      for (const dropped of sorted.slice(1)) removedIds.push(dropped.id);
    }

    // 2. 冲突的默认首选称呼处理：若存在多条 about+nickname，保留唯一胜出者，其余降级到按需记忆不丢记录。
    const aboutNicknames = deduped.filter((n) => n.section === 'about' && n.category === 'nickname');
    if (aboutNicknames.length > 1) {
      const sorted = [...aboutNicknames].sort(comparePriority);
      const winnerId = sorted[0]!.id;
      for (const note of deduped) {
        if (note.section === 'about' && note.category === 'nickname' && note.id !== winnerId) {
          note.section = 'memory';
        }
      }
    }

    // 3. 保留原有开关、指令与修订号（缺失字段以默认补齐），仅补写 schemaVersion=3。
    const nextPrefs: Record<string, unknown> = {
      enabled: typeof rawSettings.enabled === 'boolean' ? rawSettings.enabled : defaults.enabled,
      learn: typeof rawSettings.learn === 'boolean' ? rawSettings.learn : defaults.learn,
      history: typeof rawSettings.history === 'boolean' ? rawSettings.history : defaults.history,
      instructions: typeof rawSettings.instructions === 'string' ? rawSettings.instructions : defaults.instructions,
      revision: typeof rawSettings.revision === 'string' ? rawSettings.revision : '',
      schemaVersion: MEMORY_SCHEMA_VERSION,
    };

    const changes: Change[] = [];
    for (const id of removedIds) changes.push({ remove: { scope, id } });
    for (const note of deduped) {
      changes.push({
        put: { scope, id: note.id, text: note.text, kind: 'note', source: note.origin, metadata: noteMetadata(note) },
        at: note.updated,
      });
    }
    changes.push({
      put: { scope, id: 'settings', kind: 'preferences', text: '', source: 'local', metadata: nextPrefs },
      ...(settingsRow && { at: settingsRow.updated }),
    });
    this.store.change(changes);
  }

  read(): NotebookState {
    const settings = this.store.query({ scope, id: 'settings' })[0];
    const meta = (settings?.metadata ?? {}) as Partial<NotebookState>;
    const notes = this.store.query({ scope, kind: 'note' }).map(decodeNote);
    return {
      ...defaults,
      revision: '',
      schemaVersion: MEMORY_SCHEMA_VERSION,
      ...meta,
      notes,
    };
  }

  excluded() {
    return new Set(this.store.query({ scope, kind: 'exclude' }).map((r) => r.id));
  }

  // 只保存需排除的消息标识。删除记忆不会改写用户原始对话。
  private exclusions(old: Note[], writes: readonly Note[] = []): Change[] {
    if (!old.length) return [];
    // 先收集全部来源，再与记忆、修订号一起提交。来源查询失败时不产生部分写入。
    const protectedSources = new Set(writes.map((n) => n.source?.message).filter((id): id is string => !!id));
    const excluded = new Set(this.related(old));
    for (const n of old) if (n.source) excluded.add(n.source.message);
    for (const keep of protectedSources) excluded.delete(keep);
    return [...excluded].map((id) => ({ put: { scope, id, kind: 'exclude', text: '', source: 'forget' } }));
  }

  private commit(state: NotebookState, removed: Note[], writes: Note[], replace: Note[] = []) {
    const { notes, ...options } = state;
    const changes: Change[] = this.exclusions(removed, writes);
    const removedIds = new Set([...removed.map((n) => n.id), ...replace.map((n) => n.id)]);
    const writeIds = new Set(writes.map((n) => n.id));
    // 删除或改写某条记录时，同步清除其他保留记录中重叠包含旧内容的原话依据，防止交叉依据残留旧信息。
    if (removed.length) {
      const protectedSources = new Set(writes.map((n) => n.source?.message).filter((id): id is string => !!id));
      const removedSources = new Set(removed.map((n) => n.source?.message).filter((id): id is string => !!id && !protectedSources.has(id)));
      const removedTexts = removed
        .flatMap((n) => [n.text, n.evidence ?? ''])
        .map(normalizeNote)
        .filter((s) => s.length >= 2);
      for (const other of notes) {
        if (removedIds.has(other.id) || writeIds.has(other.id) || !other.evidence) continue;
        const normEv = normalizeNote(other.evidence);
        const overlapsText = removedTexts.some((t) => normEv.includes(t));
        const overlapsSource = !!other.source && removedSources.has(other.source.message) && normEv !== normalizeNote(other.text);
        if (overlapsText || overlapsSource) {
          const cleaned: Note = { ...other };
          delete cleaned.evidence;
          changes.push({
            put: { scope, id: cleaned.id, text: cleaned.text, kind: 'note', source: cleaned.origin, metadata: noteMetadata(cleaned) },
            at: cleaned.updated,
          });
        }
      }
    }
    for (const { id } of replace) changes.push({ remove: { scope, id } });
    for (const { id } of removed) if (!writes.some((n) => n.id === id)) changes.push({ remove: { scope, id } });
    for (const note of writes) {
      changes.push({
        put: { scope, id: note.id, text: note.text, kind: 'note', source: note.origin, metadata: noteMetadata(note) },
        at: note.updated,
      });
    }
    changes.push({
      put: {
        scope, id: 'settings', kind: 'preferences', text: '', source: 'local',
        metadata: { ...options, schemaVersion: MEMORY_SCHEMA_VERSION, revision: crypto.randomUUID() },
      },
    });
    this.store.change(changes);
    return this.read();
  }

  change(revision: string, action: Mutation): NotebookState {
    const state = this.read();
    if (revision !== state.revision) throw new Error('记忆已变化，请重新打开设置');
    const manual = (text: string, section: Section, category: Category = 'other'): Note => ({
      id: crypto.randomUUID(),
      section,
      category,
      text,
      origin: 'manual',
      updated: Date.now(),
    });
    switch (action.type) {
      case 'options': {
        if (typeof action.key !== 'string' || !['enabled', 'learn', 'history'].includes(action.key) || typeof action.value !== 'boolean') {
          throw new Error('无效开关');
        }
        state[action.key] = action.value;
        return this.commit(state, [], []);
      }
      case 'instructions': {
        state.instructions = field(action.instructions, 1200);
        return this.commit(state, [], []);
      }
      case 'personalize': {
        state.instructions = field(action.instructions, 1200);
        if (action.about === undefined) return this.commit(state, [], []);
        if (typeof action.about !== 'string' || action.about.includes('\0')) throw new Error('无效内容');
        const about = action.about.trim();
        if (aboutText(state) === about) return this.commit(state, [], []);
        const old = aboutNotes(state);
        const lines = about.split('\n').map((s) => s.trim()).filter(Boolean);
        for (const line of lines) field(line, 2000);
        const used = new Set<string>();
        const next = lines.map((line) => {
          const kept = old.find((n) => n.text === line && !used.has(n.id));
          if (kept) {
            used.add(kept.id);
            return kept;
          }
          return manual(line, 'about');
        });
        const removed = old.filter((n) => !used.has(n.id));
        const existing = new Set(memoryNotes(state).map((n) => normalizeNote(n.text)));
        for (const n of next) {
          const key = normalizeNote(n.text);
          if (existing.has(key)) throw new Error('已有相同记忆');
          existing.add(key);
        }
        return this.commit(state, removed, next, old);
      }
      case 'save': {
        const old = action.id !== undefined ? state.notes.find((n) => n.id === action.id) : undefined;
        const text = field(action.text, 2000);
        if (!text || (action.id !== undefined && !old)) throw new Error('无效记忆');
        const category: Category = action.category ?? old?.category ?? 'other';
        const section: Section = action.section ?? old?.section ?? suggestedSection(category);
        if (!validSections.has(section)) throw new Error('无效分区');
        const changed = !!old && old.text !== text;
        // 仅调整分类时保留原始消息与依据；改写内容则转为手动维护并排除旧依据。
        const note: Note = {
          ...(old ?? manual(text, section, category)),
          section,
          category,
          text,
          updated: Date.now(),
        };
        if (changed) {
          note.origin = 'manual';
          delete note.source;
          delete note.evidence;
        }
        validate(state, note);
        return this.commit(state, changed ? [old] : [], [note]);
      }
      case 'delete':
        return this.commit(state, state.notes.filter((n) => n.id === action.id), []);
      case 'clear': {
        const clearScope: ClearScope = action.scope ?? 'all';
        if (!['all', 'about', 'memory'].includes(clearScope)) throw new Error('无效清空范围');
        const targets = clearScope === 'all'
          ? state.notes
          : state.notes.filter((n) => n.section === clearScope);
        return this.commit(state, targets, []);
      }
      default:
        throw new Error('未知操作');
    }
  }

  remember(state: NotebookState, input: RememberInput): Note | undefined;
  remember(state: NotebookState, text: string, origin: 'explicit' | 'learned', source: Reference, old?: Note, classification?: Category, section?: Section, evidence?: string): Note | undefined;
  remember(
    state: NotebookState,
    first: RememberInput | string,
    originArg?: 'explicit' | 'learned',
    sourceArg?: Reference,
    oldArg?: Note,
    classificationArg?: Category,
    sectionArg?: Section,
    evidenceArg?: string,
  ): Note | undefined {
    const req: RememberInput = typeof first === 'string'
      ? { text: first, origin: originArg!, source: sourceArg!, old: oldArg, category: classificationArg, section: sectionArg, evidence: evidenceArg }
      : first;
    const latest = this.read();
    if (latest.revision !== state.revision || !state.enabled || (req.origin === 'learned' && !state.learn)) {
      throw new Error('记忆设置已改变');
    }
    if (this.excluded().has(req.source.message)) {
      throw new Error('该消息关联的记忆已被移除，不会从旧依据恢复');
    }
    const old = req.old;
    // 用户手改优先：自动推断不能覆盖用户手动维护的背景或记忆。
    if (old && old.origin === 'manual' && req.origin === 'learned') {
      throw new Error('该条记录由用户手动维护，自动了解不能覆盖，请仅在用户明确要求更正时更新');
    }
    const text = field(req.text, 2000);
    if (!text) throw new Error('无效记忆');
    const evidence = req.evidence !== undefined ? field(req.evidence, 2000) : undefined;
    const category: Category = req.category ?? old?.category ?? 'other';
    // 更新已有记录时保留原分区（不擅自改变旧资料用途）；助手新建记录时项目与其他具体事实不得写入关于你默认背景。
    const section: Section = old ? old.section : (req.section ?? suggestedSection(category));
    if (!validSections.has(section)) throw new Error('无效分区');
    if (!old && section === 'about' && (category === 'project' || category === 'other')) {
      throw new Error('项目资料和其他具体事实属于按需记忆，不能写入「关于你」默认背景');
    }
    if (old && section === 'about' && category === 'project') {
      throw new Error('项目资料不能归类到「关于你」默认背景');
    }
    if (old && normalizeNote(old.text) === normalizeNote(text) && old.category === category && old.section === section) {
      return undefined;
    }
    if (state.notes.some((n) => n.id !== old?.id && normalizeNote(n.text) === normalizeNote(text))) {
      return undefined;
    }
    const note: Note = {
      id: old?.id ?? crypto.randomUUID(),
      section,
      category,
      text,
      ...(evidence && { evidence }),
      origin: req.origin,
      source: req.source,
      updated: Date.now(),
    };
    validate(state, note);
    this.commit(state, old ? [old] : [], [note]);
    return note;
  }
}
