import type { Change, Memory, Stored } from './index.js';
import {
  ABOUT_PROFILE_ID,
  categories,
  type Category,
  type ClearScope,
  type Mutation,
  type Note,
  type NotebookState,
  type Preferences,
  type Reference,
  type Section,
} from './personal.js';

const scope = 'local-user';
export const MEMORY_SCHEMA_VERSION = 4;
const defaults: Preferences = { enabled: true, learn: true, history: false, instructions: '' };
const validOrigins = new Set<Note['origin']>(['manual', 'explicit', 'learned']);
const validSections = new Set<Section>(['about', 'memory']);

export const normalizeNote = (text: string) => text.replace(/[\s。，,.!?！？；;:："'“”‘’「」『』（）()\[\]【】]+/g, '').toLowerCase();

function field(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) throw new Error('无效内容');
  return value.trim();
}

function profileField(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) throw new Error('无效内容');
  return value.replace(/\r\n?/g, '\n').trim();
}

function isReference(value: unknown): value is Reference {
  if (!value || typeof value !== 'object') return false;
  const ref = value as Record<string, unknown>;
  return typeof ref.thread === 'string' && ref.thread.length > 0 &&
    typeof ref.message === 'string' && ref.message.length > 0 &&
    (ref.updated === undefined || (typeof ref.updated === 'number' && Number.isFinite(ref.updated))) &&
    (ref.revision === undefined || (typeof ref.revision === 'string' && ref.revision.length > 0));
}

export interface AboutProvenance {
  source: Reference;
  evidence?: string;
  clauses?: string[];
}

interface AboutRecord {
  text: string;
  updated: number;
  origin: Note['origin'];
  editedByUser: boolean;
  provenance: AboutProvenance[];
  manualSegments: string[];
  removedByUser: string[];
}

function emptyAbout(): AboutRecord {
  return {
    text: '',
    updated: 0,
    origin: 'manual',
    editedByUser: false,
    provenance: [],
    manualSegments: [],
    removedByUser: [],
  };
}

function decodeProvenance(raw: unknown): AboutProvenance[] {
  if (!Array.isArray(raw)) return [];
  const items: AboutProvenance[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (!isReference(rec.source)) continue;
    const evidence = typeof rec.evidence === 'string' && rec.evidence.trim() ? rec.evidence.trim() : undefined;
    const clauses = decodeStringList(rec.clauses);
    items.push({
      source: rec.source,
      ...(evidence && { evidence }),
      ...(clauses.length && { clauses }),
    });
  }
  return items;
}

function decodeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
}

function decodeAbout(row: Stored | undefined): AboutRecord {
  if (!row) return emptyAbout();
  const meta = (row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata))
    ? row.metadata as Record<string, unknown>
    : {};
  const origin: Note['origin'] = validOrigins.has(row.source as Note['origin'])
    ? row.source as Note['origin']
    : 'manual';
  return {
    text: row.text,
    updated: row.updated,
    origin,
    editedByUser: meta.editedByUser === true,
    provenance: decodeProvenance(meta.provenance),
    manualSegments: decodeStringList(meta.manualSegments),
    removedByUser: decodeStringList(meta.removedByUser),
  };
}

function aboutMetadata(record: AboutRecord): Record<string, unknown> {
  return {
    ...(record.editedByUser && { editedByUser: true }),
    ...(record.provenance.length && { provenance: record.provenance }),
    ...(record.manualSegments.length && { manualSegments: record.manualSegments }),
    ...(record.removedByUser.length && { removedByUser: record.removedByUser }),
  };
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

function legacyAboutOrder(note: Note): number {
  const boost = note.origin === 'manual' ? 1 : 0;
  switch (note.category) {
    case 'nickname': return 99;
    case 'identity': return 95 + boost;
    case 'preference': return 93 + boost;
    default: return 91 + boost;
  }
}

function splitClauses(text: string): string[] {
  return text.split(/[\r\n。！？；;，,]+/).map((s) => s.trim()).filter(Boolean);
}

function uniqueSegments(items: readonly string[], limit = 40): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = raw.trim().slice(0, 120);
    const key = normalizeNote(clean);
    if (key.length < 2 || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

function hasSegment(text: string, segment: string): boolean {
  const needle = normalizeNote(segment);
  return needle.length < 2 || normalizeNote(text).includes(needle);
}

function diffClauses(oldText: string, newText: string): { removed: string[]; added: string[] } {
  const oldClauses = splitClauses(oldText);
  const newClauses = splitClauses(newText);
  const oldKeys = new Set(oldClauses.map(normalizeNote));
  const newKeys = new Set(newClauses.map(normalizeNote));
  return {
    removed: uniqueSegments(oldClauses.filter((c) => !newKeys.has(normalizeNote(c)))),
    added: uniqueSegments(newClauses.filter((c) => !oldKeys.has(normalizeNote(c)))),
  };
}

function validateMemoryNote(state: NotebookState, note: Note) {
  if (note.section !== 'memory' || typeof note.category !== 'string' || !Object.hasOwn(categories, note.category)) {
    throw new Error('无效的分区或类型');
  }
  const others = state.notes.filter((n) => n.id !== note.id);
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

export function aboutText(state: Pick<NotebookState, 'about'>) {
  return state.about;
}

export interface RememberInput {
  text: string;
  evidence?: string | undefined;
  origin: 'explicit' | 'learned';
  source: Reference;
  old?: Note | undefined;
  section?: Section | undefined;
  category?: Category | undefined;
  /** 经宿主核实用户确认后为 true；关闭自动了解或变更用户手改记录时必须为 true。 */
  confirmed?: boolean | undefined;
}

export interface UpdateAboutInput {
  text: string;
  evidence?: string | undefined;
  origin: 'explicit' | 'learned';
  source: Reference;
  /** 经宿主核实用户确认后为 true；关闭自动了解、变更手改内容、恢复已删内容或清空简介时必须为 true。 */
  confirmed?: boolean | undefined;
  /** @deprecated 等同于 confirmed，仅保留向后兼容。 */
  allowOverwriteManual?: boolean | undefined;
}

export interface AboutUpdateCheck {
  currentText: string;
  nextText: string;
  changed: boolean;
  clearing: boolean;
  editedByUser: boolean;
  missingManual: string[];
  revivedRemoved: string[];
}

export interface UpdateAboutResult {
  changed: boolean;
  existedBefore: boolean;
  existsNow: boolean;
  about: string;
}

export class Notebook {
  constructor(
    private readonly store: Memory,
    private readonly related: (removed: readonly Note[]) => Iterable<string> = () => [],
  ) {
    this.migrate();
  }

  /**
   * 原子幂等升级至 Memory 3.1 / 简介模式（schemaVersion = 4）：
   * - 旧版「关于你」资料（v1/v2 usage=base / kind=about 或 v3 section='about'）按优先级无损整合为单一 profile 简介，不静默截断，不额外调用模型
   * - 保留内部来源追踪（provenance）与手动修改锚点（manualSegments），移除旧分条 about 记录避免出现两份可独立修改的背景
   * - 旧按需记忆（usage=lookup / section='memory'）严格留在 notes，绝不扩大外发范围
   * - 全新空库不写库（revision=''）；已升级库零写库，完全幂等
   * - 整批通过 store.change（SAVEPOINT）原子提交，中断或出错时完整回滚
   */
  private migrate() {
    const settingsRow = this.store.query({ scope, id: 'settings' })[0];
    const profileRow = this.store.query({ scope, id: 'profile' })[0];
    const rawNotes = this.store.query({ scope, kind: 'note' });
    if (!settingsRow && !profileRow && !rawNotes.length) return;
    const rawSettings = (settingsRow?.metadata ?? {}) as Record<string, unknown>;
    const currentVersion = typeof rawSettings.schemaVersion === 'number' ? rawSettings.schemaVersion : 0;
    const notesNeedUpgrade = rawNotes.some((row) => {
      const m = row.metadata as Record<string, unknown> | undefined;
      return !m || typeof m !== 'object' || Array.isArray(m) ||
        m.section !== 'memory' || 'usage' in m || 'kind' in m;
    });
    if (currentVersion >= MEMORY_SCHEMA_VERSION && !notesNeedUpgrade) return;

    const decoded = rawNotes.map(decodeNote);

    // 1. 异常旧库去重（不扩大默认外发范围，同区按手改 > 最新 > 明确优先）。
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

    // 2. 冲突的旧默认首选称呼：保留唯一胜出者进入简介，其余降级保留在按需记忆中绝不丢数据。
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

    // 3. 将旧版关于你条目无损整合进单一 profile 简介（按称呼 > 身份 > 偏好 > 其他、手改与最新优先）。
    const legacyAbout = deduped
      .filter((n) => n.section === 'about')
      .sort((a, b) => legacyAboutOrder(b) - legacyAboutOrder(a) || b.updated - a.updated || a.id.localeCompare(b.id));
    const keptMemories = deduped.filter((n) => n.section === 'memory');

    const profile = decodeAbout(profileRow);
    const existingKeys = new Set(
      profile.text.split(/\n+/).map(normalizeNote).filter(Boolean),
    );
    const paragraphs: string[] = profile.text.trim() ? [profile.text.trim()] : [];
    const provenance: AboutProvenance[] = [...profile.provenance];
    const seenProv = new Set(provenance.map((p) => `${p.source.message}\0${normalizeNote(p.evidence ?? p.clauses?.join('') ?? '')}`));
    const manualAnchors: string[] = [...profile.manualSegments];
    let editedByUser = profile.editedByUser;
    let latestUpdated = profile.updated;
    let latestOrigin: Note['origin'] = profile.origin;

    for (const item of legacyAbout) {
      removedIds.push(item.id);
      const text = item.text.trim();
      if (text && !existingKeys.has(normalizeNote(text))) {
        paragraphs.push(text);
        existingKeys.add(normalizeNote(text));
      }
      if (item.source) {
        const evidence = item.evidence?.trim();
        const clauses = uniqueSegments(splitClauses(text));
        const provKey = `${item.source.message}\0${normalizeNote(evidence ?? clauses.join(''))}`;
        if ((evidence || clauses.length) && !seenProv.has(provKey)) {
          seenProv.add(provKey);
          provenance.push({
            source: item.source,
            ...(evidence && { evidence }),
            ...(clauses.length && { clauses }),
          });
        }
      }
      if (item.origin === 'manual') {
        editedByUser = true;
        manualAnchors.push(...splitClauses(text));
      }
      if (item.updated >= latestUpdated) {
        latestUpdated = item.updated;
        latestOrigin = item.origin;
      }
    }

    const nextProfile: AboutRecord = {
      text: paragraphs.join('\n\n'),
      updated: latestUpdated || (paragraphs.length ? Date.now() : 0),
      origin: editedByUser ? 'manual' : latestOrigin,
      editedByUser,
      provenance,
      manualSegments: uniqueSegments(manualAnchors),
      removedByUser: profile.removedByUser,
    };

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
    for (const note of keptMemories) {
      changes.push({
        put: { scope, id: note.id, text: note.text, kind: 'note', source: note.origin, metadata: noteMetadata(note) },
        at: note.updated,
      });
    }
    if (nextProfile.text || profileRow) {
      changes.push({
        put: {
          scope,
          id: 'profile',
          kind: 'profile',
          source: nextProfile.origin,
          text: nextProfile.text,
          metadata: aboutMetadata(nextProfile),
        },
        ...(nextProfile.updated > 0 && { at: nextProfile.updated }),
      });
    }
    changes.push({
      put: { scope, id: 'settings', kind: 'preferences', text: '', source: 'local', metadata: nextPrefs },
      ...(settingsRow && { at: settingsRow.updated }),
    });
    this.store.change(changes);
  }

  private readAboutRecord(): AboutRecord {
    return decodeAbout(this.store.query({ scope, id: 'profile' })[0]);
  }

  read(): NotebookState {
    const settings = this.store.query({ scope, id: 'settings' })[0];
    const meta = (settings?.metadata ?? {}) as Partial<Preferences & { revision: string; schemaVersion: number }>;
    const profile = this.readAboutRecord();
    const notes = this.store.query({ scope, kind: 'note' }).map(decodeNote);
    return {
      ...defaults,
      revision: '',
      schemaVersion: MEMORY_SCHEMA_VERSION,
      ...meta,
      about: profile.text,
      aboutUpdated: profile.text ? profile.updated : 0,
      ...(profile.editedByUser && profile.text && { aboutEditedByUser: true }),
      notes,
    };
  }

  excluded() {
    return new Set(this.store.query({ scope, kind: 'exclude' }).map((r) => r.id));
  }

  // 只保存需排除的消息标识。删除或修改记忆不会改写用户原始对话。
  private exclusions(old: Note[], writes: readonly Note[] = [], extraSources: readonly string[] = []): Change[] {
    if (!old.length && !extraSources.length) return [];
    // 先收集全部来源，再与记忆、修订号一起提交。来源查询失败时不产生部分写入。
    const protectedSources = new Set(writes.map((n) => n.source?.message).filter((id): id is string => !!id));
    const excluded = new Set(old.length ? this.related(old) : []);
    for (const n of old) if (n.source) excluded.add(n.source.message);
    for (const id of extraSources) if (id) excluded.add(id);
    for (const keep of protectedSources) excluded.delete(keep);
    return [...excluded].map((id) => ({ put: { scope, id, kind: 'exclude', text: '', source: 'forget' } }));
  }

  private commit(
    state: NotebookState,
    removed: Note[],
    writes: Note[],
    options: {
      profile?: AboutRecord;
      removedProfileSources?: readonly string[];
      removedProfileNotes?: readonly Note[];
    } = {},
  ) {
    const { enabled, learn, history, instructions } = state;
    const allRemovedForExclusions = [...removed, ...(options.removedProfileNotes ?? [])];
    const extraSources = options.removedProfileSources ?? [];
    const changes: Change[] = this.exclusions(allRemovedForExclusions, writes, extraSources);

    const removedIds = new Set(removed.map((n) => n.id));
    const writeIds = new Set(writes.map((n) => n.id));
    // 删除或改写某条记录或简介来源时，仅对共享同一失效来源消息的其他保留记录清理重叠原话依据；
    // 不同来源的独立记录即使包含相同短词也不清除其本地溯源依据，模型外发隔离由检索与阅读链路统一保证。
    const protectedSources = new Set(writes.map((n) => n.source?.message).filter((id): id is string => !!id));
    const removedSources = new Set<string>();
    for (const n of removed) {
      if (n.source?.message && !protectedSources.has(n.source.message)) removedSources.add(n.source.message);
    }
    for (const id of extraSources) {
      if (id && !protectedSources.has(id)) removedSources.add(id);
    }
    if (removedSources.size) {
      for (const other of state.notes) {
        if (removedIds.has(other.id) || writeIds.has(other.id) || !other.evidence || !other.source) continue;
        if (!removedSources.has(other.source.message)) continue;
        if (normalizeNote(other.evidence) === normalizeNote(other.text)) continue;
        const cleaned: Note = { ...other };
        delete cleaned.evidence;
        changes.push({
          put: { scope, id: cleaned.id, text: cleaned.text, kind: 'note', source: cleaned.origin, metadata: noteMetadata(cleaned) },
          at: cleaned.updated,
        });
      }
    }

    for (const { id } of removed) if (!writes.some((n) => n.id === id)) changes.push({ remove: { scope, id } });
    for (const note of writes) {
      changes.push({
        put: { scope, id: note.id, text: note.text, kind: 'note', source: note.origin, metadata: noteMetadata(note) },
        at: note.updated,
      });
    }
    if (options.profile) {
      const p = options.profile;
      changes.push({
        put: {
          scope,
          id: 'profile',
          kind: 'profile',
          source: p.origin,
          text: p.text,
          metadata: aboutMetadata(p),
        },
        ...(p.updated > 0 && { at: p.updated }),
      });
    }
    changes.push({
      put: {
        scope,
        id: 'settings',
        kind: 'preferences',
        text: '',
        source: 'local',
        metadata: {
          enabled,
          learn,
          history,
          instructions,
          schemaVersion: MEMORY_SCHEMA_VERSION,
          revision: crypto.randomUUID(),
        },
      },
    });
    this.store.change(changes);
    return this.read();
  }

  private buildProfileTransition(
    current: AboutRecord,
    nextText: string,
    mode: 'user' | 'ai',
    aiMeta?: { source: Reference; evidence?: string; origin: 'explicit' | 'learned'; confirmed: boolean },
  ): {
    profile: AboutRecord;
    removedSources: string[];
    removedNotes: Note[];
  } {
    const now = Date.now();
    const diff = diffClauses(current.text, nextText);
    const clearingAll = Boolean(current.text.trim()) && !nextText.trim();

    // 计算哪些内部来源已因本次编辑/删除/清空而失效
    const survivingProvenance: AboutProvenance[] = [];
    const removedSources: string[] = [];
    const removedNotes: Note[] = [];

    if (clearingAll) {
      for (const p of current.provenance) {
        removedSources.push(p.source.message);
        const desc = p.evidence ?? p.clauses?.join('，') ?? '';
        if (desc) {
          removedNotes.push({
            id: ABOUT_PROFILE_ID,
            section: 'about',
            category: 'other',
            text: desc,
            ...(p.evidence && { evidence: p.evidence }),
            origin: current.origin,
            updated: current.updated || now,
          });
        }
      }
      const clauses = uniqueSegments(splitClauses(current.text), 80);
      for (const seg of clauses.length ? clauses : [current.text]) {
        removedNotes.push({
          id: ABOUT_PROFILE_ID,
          section: 'about',
          category: 'other',
          text: seg,
          origin: current.origin,
          updated: current.updated || now,
        });
      }
    } else if (diff.removed.length) {
      for (const p of current.provenance) {
        const anchors = p.clauses?.length ? p.clauses : (p.evidence ? splitClauses(p.evidence) : []);
        const invalidated = !anchors.length || anchors.some((a) => !hasSegment(nextText, a));
        if (invalidated) {
          removedSources.push(p.source.message);
          const desc = p.evidence ?? p.clauses?.join('，') ?? '';
          if (desc) {
            removedNotes.push({
              id: ABOUT_PROFILE_ID,
              section: 'about',
              category: 'other',
              text: desc,
              ...(p.evidence && { evidence: p.evidence }),
              origin: current.origin,
              updated: current.updated || now,
            });
          }
        } else {
          survivingProvenance.push(p);
        }
      }
      for (const seg of diff.removed) {
        removedNotes.push({
          id: ABOUT_PROFILE_ID,
          section: 'about',
          category: 'other',
          text: seg,
          origin: current.origin,
          updated: current.updated || now,
        });
      }
    } else {
      survivingProvenance.push(...current.provenance);
    }

    if (mode === 'user') {
      const keptManual = nextText
        ? current.manualSegments.filter((seg) => hasSegment(nextText, seg))
        : [];
      const nextManual = nextText
        ? uniqueSegments([...keptManual, ...diff.added])
        : [];
      // 整份清空时旧来源已写入 deleted_sources 永久隔离，空简介重置为干净起点，不阻塞用户在全新消息中重新自我介绍。
      const nextRemoved = clearingAll
        ? []
        : uniqueSegments([
            ...current.removedByUser.filter((seg) => !hasSegment(nextText, seg)),
            ...diff.removed,
          ]);
      return {
        profile: {
          text: nextText,
          updated: nextText ? now : 0,
          origin: 'manual',
          editedByUser: nextText.length > 0,
          provenance: nextText ? survivingProvenance : [],
          manualSegments: nextManual,
          removedByUser: nextRemoved,
        },
        removedSources: [...new Set(removedSources)],
        removedNotes,
      };
    }

    // AI 维护模式：不复制整段对话，只记录来源消息及简短新增分句（和可选短原话）。
    const { source, evidence, origin, confirmed } = aiMeta!;
    const provList = [...survivingProvenance];
    if (nextText) {
      const clauses = diff.added.length ? diff.added : uniqueSegments(splitClauses(nextText));
      const key = `${source.message}\0${source.revision ?? ''}\0${normalizeNote(evidence ?? clauses.join(''))}`;
      if (!provList.some((p) => `${p.source.message}\0${p.source.revision ?? ''}\0${normalizeNote(p.evidence ?? p.clauses?.join('') ?? '')}` === key)) {
        provList.push({
          source,
          ...(evidence && { evidence }),
          ...(clauses.length && { clauses }),
        });
      }
    }
    const keptManual = nextText
      ? current.manualSegments.filter((seg) => hasSegment(nextText, seg))
      : [];
    // 经用户确认调整手改内容时，保留其余未改动的手改分句，并将用户确认的新替换分句也纳入保护，不解锁整篇手改内容。
    const manualChanged = current.editedByUser && current.manualSegments.some((seg) => !hasSegment(nextText, seg));
    const nextManual = nextText
      ? uniqueSegments(confirmed && manualChanged ? [...keptManual, ...diff.added] : keptManual)
      : [];
    const nextRemoved = clearingAll
      ? []
      : uniqueSegments([
          ...current.removedByUser.filter((seg) => !(confirmed && hasSegment(nextText, seg))),
          ...(confirmed ? diff.removed : []),
        ]);
    return {
      profile: {
        text: nextText,
        updated: nextText ? now : 0,
        origin: current.editedByUser && nextManual.length > 0 ? 'manual' : origin,
        editedByUser: nextText.length > 0 && current.editedByUser && nextManual.length > 0,
        provenance: nextText ? provList : [],
        manualSegments: nextManual,
        removedByUser: nextRemoved,
      },
      removedSources: [...new Set(removedSources)],
      removedNotes,
    };
  }

  change(revision: string, action: Mutation): NotebookState {
    const state = this.read();
    if (revision !== state.revision) throw new Error('记忆已变化，请重新打开设置');
    const manual = (text: string, category: Category = 'other'): Note => ({
      id: crypto.randomUUID(),
      section: 'memory',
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
      case 'about': {
        const current = this.readAboutRecord();
        const limit = Math.max(12000, current.text.length + 2000);
        const nextAbout = profileField(action.about, limit);
        if (nextAbout === current.text) return this.commit(state, [], []);
        const transition = this.buildProfileTransition(current, nextAbout, 'user');
        return this.commit(state, [], [], {
          profile: transition.profile,
          removedProfileSources: transition.removedSources,
          removedProfileNotes: transition.removedNotes,
        });
      }
      case 'personalize': {
        state.instructions = field(action.instructions, 1200);
        if (action.about === undefined) return this.commit(state, [], []);
        const current = this.readAboutRecord();
        const limit = Math.max(12000, current.text.length + 2000);
        const nextAbout = profileField(action.about, limit);
        if (nextAbout === current.text) return this.commit(state, [], []);
        const transition = this.buildProfileTransition(current, nextAbout, 'user');
        return this.commit(state, [], [], {
          profile: transition.profile,
          removedProfileSources: transition.removedSources,
          removedProfileNotes: transition.removedNotes,
        });
      }
      case 'save': {
        if (action.section === 'about') {
          throw new Error('「关于你」已整合为用户简介，请通过 about 操作维护');
        }
        const old = action.id !== undefined ? state.notes.find((n) => n.id === action.id) : undefined;
        const text = field(action.text, 2000);
        if (!text || (action.id !== undefined && !old)) throw new Error('无效记忆');
        const category: Category = action.category ?? old?.category ?? 'other';
        const changed = !!old && old.text !== text;
        const note: Note = {
          ...(old ?? manual(text, category)),
          section: 'memory',
          category,
          text,
          updated: Date.now(),
        };
        if (changed) {
          note.origin = 'manual';
          delete note.source;
          delete note.evidence;
        }
        validateMemoryNote(state, note);
        return this.commit(state, changed ? [old] : [], [note]);
      }
      case 'delete':
        return this.commit(state, state.notes.filter((n) => n.id === action.id), []);
      case 'clear': {
        const clearScope: ClearScope = action.scope ?? 'all';
        if (!['all', 'about', 'memory'].includes(clearScope)) throw new Error('无效清空范围');
        const removedNotes = clearScope === 'about' ? [] : state.notes;
        if (clearScope === 'memory') {
          return this.commit(state, removedNotes, []);
        }
        const current = this.readAboutRecord();
        if (!current.text) {
          return this.commit(state, removedNotes, []);
        }
        const transition = this.buildProfileTransition(current, '', 'user');
        return this.commit(state, removedNotes, [], {
          profile: transition.profile,
          removedProfileSources: transition.removedSources,
          removedProfileNotes: transition.removedNotes,
        });
      }
      default:
        throw new Error('未知操作');
    }
  }

  /** 检查拟写入的「关于你」是否改动了用户手改分句、触及已移除内容或清空简介，供确认边界与写入前共用。 */
  inspectAboutUpdate(nextTextRaw: string): AboutUpdateCheck {
    const current = this.readAboutRecord();
    const limit = Math.max(4000, current.text.length + 1000);
    const nextText = profileField(nextTextRaw, limit);
    const changed = normalizeNote(nextText) !== normalizeNote(current.text);
    const clearing = Boolean(current.text.trim()) && !nextText.trim();
    const missingManual = current.editedByUser
      ? current.manualSegments.filter((seg) => !hasSegment(nextText, seg))
      : [];
    const revivedRemoved = current.removedByUser.filter((seg) => hasSegment(nextText, seg));
    return {
      currentText: current.text,
      nextText,
      changed,
      clearing,
      editedByUser: current.editedByUser,
      missingManual,
      revivedRemoved,
    };
  }

  /**
   * 由主模型工具调用更新「关于你」用户简介：
   * - 支持自然整合、合并重复、重组段落、补充新信息与经确认的更正/移除
   * - 保护用户手动编辑过的内容不被自动了解覆盖或删去，同时不锁定整份简介（保留手改分句的日常补充直接生效）
   * - 一次经确认的更正仅替换被改动分句，其余手改分句与确认后的新内容继续受保护
   */
  updateAbout(state: NotebookState, input: UpdateAboutInput): UpdateAboutResult {
    const latest = this.read();
    if (latest.revision !== state.revision || !state.enabled) {
      throw new Error('记忆设置已改变');
    }
    const confirmed = input.confirmed === true || input.allowOverwriteManual === true;
    if (!state.learn && !confirmed) {
      throw new Error('自动了解已关闭，需经用户确认后才能更新简介');
    }
    if (this.excluded().has(input.source.message)) {
      throw new Error('该消息关联的背景已被移除，不会从旧依据恢复');
    }
    const current = this.readAboutRecord();
    const check = this.inspectAboutUpdate(input.text);
    const evidence = input.evidence !== undefined ? field(input.evidence, 600) : undefined;

    const existedBefore = current.text.trim().length > 0;
    if (!check.changed) {
      return { changed: false, existedBefore, existsNow: existedBefore, about: current.text };
    }

    if (check.clearing && !confirmed) {
      throw new Error('清空「关于你」简介需经用户确认');
    }

    // 1. 保护用户手动编辑过的内容不被自动了解覆盖或删除，同时允许保留手改并补充新信息。
    if (check.missingManual.length && !confirmed) {
      throw new Error(`用户已手动修改过「关于你」（如“${check.missingManual[0]}”），补充新信息时请保留用户修改的内容，变更手改内容需经用户确认`);
    }

    // 2. 防复活：未经用户确认，不能把用户已删除或纠正的旧内容写回简介。
    if (check.revivedRemoved.length && !confirmed) {
      throw new Error('简介不能恢复用户已移除或纠正的旧内容');
    }

    const transition = this.buildProfileTransition(current, check.nextText, 'ai', {
      source: input.source,
      ...(evidence && { evidence }),
      origin: confirmed ? 'explicit' : 'learned',
      confirmed,
    });
    const updated = this.commit(state, [], [], {
      profile: transition.profile,
      removedProfileSources: transition.removedSources,
      removedProfileNotes: transition.removedNotes,
    });
    return {
      changed: true,
      existedBefore,
      existsNow: updated.about.trim().length > 0,
      about: updated.about,
    };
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
    if (latest.revision !== state.revision || !state.enabled) {
      throw new Error('记忆设置已改变');
    }
    const confirmed = req.confirmed === true;
    if (!state.learn && !confirmed) {
      throw new Error('自动了解已关闭，需经用户确认后才能写入记忆');
    }
    if (this.excluded().has(req.source.message)) {
      throw new Error('该消息关联的记忆已被移除，不会从旧依据恢复');
    }
    const old = req.old;
    // 用户手改优先：未经用户确认不能覆盖用户手动维护的记忆。
    if (old && old.origin === 'manual' && !confirmed) {
      throw new Error('该条记录由用户手动维护，变更需经用户确认');
    }
    if (req.section === 'about') {
      throw new Error('「关于你」简介请使用 updateAbout 维护，remember 仅用于按需记忆');
    }
    const text = field(req.text, 2000);
    if (!text) throw new Error('无效记忆');
    const evidence = req.evidence !== undefined ? (field(req.evidence, 600) || undefined) : undefined;
    const category: Category = req.category ?? old?.category ?? 'other';
    if (old && normalizeNote(old.text) === normalizeNote(text) && old.category === category) {
      return undefined;
    }
    if (state.notes.some((n) => n.id !== old?.id && normalizeNote(n.text) === normalizeNote(text))) {
      return undefined;
    }
    const note: Note = {
      id: old?.id ?? crypto.randomUUID(),
      section: 'memory',
      category,
      text,
      ...(evidence && { evidence }),
      origin: old?.origin === 'manual' ? 'manual' : (confirmed ? 'explicit' : 'learned'),
      source: req.source,
      updated: Date.now(),
    };
    validateMemoryNote(state, note);
    this.commit(state, old ? [old] : [], [note]);
    return note;
  }
}
