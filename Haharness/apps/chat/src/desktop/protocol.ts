export interface Reference {
  updated?: number;
  thread: string;
  message: string;
}

export const categories = {
  nickname: '称呼', identity: '个人背景', preference: '长期偏好', project: '项目资料', other: '其他',
};
export type Category = keyof typeof categories;
export type Usage = 'base' | 'lookup';
export const suggestedUsage = (category: Category): Usage =>
  category === 'project' || category === 'other' ? 'lookup' : 'base';

export interface Note {
  category: Category;
  usage: Usage;
  id: string;
  kind: 'about' | 'saved';
  text: string;
  origin: 'manual' | 'explicit' | 'learned';
  source?: Reference;
  updated: number;
}

export interface Preferences {
  enabled: boolean;
  learn: boolean;
  history: boolean;
  instructions: string;
}

export interface NotebookState extends Preferences {
  revision: string;
  notes: Note[];
}

export type Mutation =
  | { type: 'options'; key: 'enabled' | 'learn' | 'history'; value: boolean }
  | { type: 'personalize'; about: string; instructions: string }
  | { type: 'save'; text: string; id?: string; category?: Category; usage?: Usage }
  | { type: 'delete'; id: string }
  | { type: 'clear' };

export interface Segment {
  location: string;
  text: string;
  imageUrl?: string;
}

export interface Material {
  reusable?: boolean;
  location?: string;
  imageUrl?: string;
  title: string;
  text: string;
  message?: string;
}

export interface Revision {
  id: string;
  created: number;
  text: string;
  materials?: Material[];
  mentions?: Mention[];
  choices?: Choice[];
  web?: boolean;
  skipFiles?: boolean;
  /** 接受本条追加前已向用户展示的公开回答片段（不含内部推理与工具协议）。 */
  before?: string;
  /** 关联资料已删除，before 仅保留供本地查看，禁止外发或跨会话检索。 */
  beforeDetached?: boolean;
  /** 是否已向模型提交。未提交时仅在异常状态提示。 */
  submitted?: boolean;
}

export type Intervention =
  | { type: 'pause' | 'resume' }
  | { type: 'supplement'; text: string; materials?: Material[]; mentions?: Mention[]; web?: boolean; skipFiles?: boolean }
  | { type: 'approve' | 'reject'; ticket: string };

export type Diagnostic = { revision?: number } & ((import('@haharness/loop').TraceEvent & { context?: number; compressed?: number }) |
  { kind: 'control'; action: Intervention['type']; step: number });
import type { Mention, Choice, TaskSnapshot } from '@haharness/ability';
export type { Mention, Choice, TaskSnapshot };
export interface Progress {
  research?: { records: number; matched: number; domains: number };
  excess?: { requested: number; remaining: number }[];
  trace?: Diagnostic[];
  rounds?: (import('@haharness/loop').RevisionBudget & {
    applied: number; startAction: number; firstStep: number; started: number;
    recovery?: 'summary' | 'retry'; knownTokens: number; incomplete?: boolean;
    ended?: number; recoveryInterrupted?: boolean;
  })[];
  failure?: string;
  recovery?: 'summary' | 'retry';
  resumed?: boolean;
  id: string;
  started: number;
  elapsed?: number;
  step: number;
  phase: 'thinking' | 'calling_tool' | 'waiting_approval' | 'completed' | 'cancelled' | 'failed' | 'limited';
  paused?: boolean;
  approval?: { ticket: string; note: string; updated: number } | { ticket: string; choice: Choice; reason: string };
  planRevision?: number;
  plans?: { steps: string[]; completed: number }[];
  tasks?: TaskSnapshot[];
  applied: number;
}

export interface Evidence {
  kind: 'history' | 'note' | 'web';
  id: string;
  ref?: string;
  updated?: number;
  found?: boolean;
  read?: boolean;
  cited?: boolean;
}

export interface Message {
  mentions?: Mention[];
  choices?: Choice[];
  run?: Progress;
  additions?: string[];
  revisions?: Revision[];
  /** 重新生成回滚时保留的新增追加记录（仅供查看与找回，不作为已完成回答的历史正文、不自动发送、不恢复授权）。 */
  rolledBackRevisions?: Revision[];
  evidence?: Evidence[];
  materials?: Material[];
  skipFiles?: boolean;
  reused?: { source: string; revision?: string; index: number; title: string; location?: string }[];
  decision?: string;
  thinking?: boolean;
  thinkingConfirmed?: boolean;
  id: string;
  parent: string | null;
  role: 'user' | 'assistant';
  content: string;
  created: number;
  updated: number;
  status: 'generating' | 'complete' | 'stopped' | 'interrupted' | 'error' | 'truncated';
  error?: string;
  omitted?: number;
  detached?: boolean;
  localOnly?: boolean;
  context?: {
    decision?: string; plan?: boolean;
    used: number; available: number; reserve: number; actual?: number; factor: number;
    omitted: string[]; excerpts: { source: string; text: string }[];
  };
  compressed?: number;
  references?: Reference[];
  usedNotes?: string[];
  memoryEvent?: string;
  actions?: { committed?: boolean; query?: string; title: string; summary: string; status: 'pending' | 'success' | 'failed'; elapsed?: number }[];
  memoryChanges?: { label: string; added?: string }[];
  pages?: { url: string; title: string }[];
  addedNote?: string;
  privateTurn?: boolean;
  cursor?: { tool: string; nextOffset: number };
  resumeLength?: number;
  model?: string;
  totalTokens?: number;
}

export interface Organization {
  pinned?: boolean;
  archived?: boolean;
  group?: string;
  manualTitle?: boolean;
}

export interface Thread extends Organization {
  id: string;
  title: string;
  updated: number;
  messages: Message[];
}

export type Action =
  | { type: 'send'; mentions?: Mention[]; question: string; skipFiles?: boolean; web?: boolean; thinking?: boolean; materials?: Material[] }
  | { type: 'edit'; target: string; question: string }
  | { type: 'regenerate' | 'resume' | 'retry' | 'continue'; target: string };

export interface RunOutcome {
  runId: string;
  replyId: string;
  status: Message['status'];
  rolledBack?: boolean;
  recoveredRevisions?: Revision[];
}

export interface Result {
  thread: Thread;
  notice?: string;
  outcome?: RunOutcome;
}

export type Annotation = { type: 'reuse'; index: number; enabled: boolean; revision?: string } |
  { type: 'decision'; text: string } |
  { type: 'clearRollback'; revision?: string };

export interface Desktop {
  choices(query?: string): Promise<Choice[]>;
  diagnostic(run: string): Promise<string | undefined>;
  copyText(text: string): Promise<void>;
  parseFile(name: string, bytes: ArrayBuffer): Promise<Segment[]>;
  annotate(id: string, source: string, change: Annotation): Promise<Thread>;
  detach(id: string, source: string, index: number, revision?: string): Promise<Thread>;
  list(): Promise<Thread[]>;
  notebook(): Promise<NotebookState>;
  change(revision: string, mutation: Mutation): Promise<NotebookState>;
  ask(id: string, action: Action, request?: string): Promise<Result>;
  control(id: string, run: string, action: Intervention): Promise<void>;
  stop(id: string): Promise<void>;
  rename(id: string, title: string, options?: Organization): Promise<void>;
  exportMarkdown(id: string): Promise<boolean>;
  openLink(url: string): Promise<void>;
  remove(id: string): Promise<void>;
  onStart(listener: (thread: Thread, request: string) => void): () => void;
  onDelta(listener: (id: string, text: string, request: string) => void): () => void;
}

export function publicUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\//i.test(value) || /[\s\\]/.test(value)) return '';
  const url = URL.parse(value);
  return url && !url.username && !url.password && url.href.length <= 2048 ? url.href : '';
}

/** 统一兼容新结构化 revisions 与旧版纯文本 additions。 */
export function revisionsOf(reply?: Pick<Message, 'id' | 'updated' | 'revisions' | 'additions' | 'run'>): Revision[] {
  if (reply?.revisions?.length) return reply.revisions;
  if (!reply?.additions?.length) return [];
  const applied = reply.run?.applied ?? reply.additions.length;
  return reply.additions.map((text, index) => ({
    id: `${reply.id}-legacy-${index}`,
    created: reply.updated,
    text,
    submitted: index < applied,
  }));
}

/** 返回某轮次最近一次明确的会话资料排除选择：优先采用最后一条带显式 skipFiles 的修订，否则沿用首问设置。 */
export function effectiveSkipFiles(
  user?: Pick<Message, 'skipFiles'>,
  reply?: Pick<Message, 'id' | 'updated' | 'revisions' | 'additions' | 'run'>,
): boolean {
  const revs = revisionsOf(reply);
  for (let i = revs.length - 1; i >= 0; i--) {
    if (typeof revs[i]!.skipFiles === 'boolean') return revs[i]!.skipFiles!;
  }
  return !!user?.skipFiles;
}

/** 将中断/回滚的重新生成期间新增的修订脱权合并到原完整回答的 rolledBackRevisions，去重并保留真实提交状态。 */
export function mergeRolledBackRevisions(previous: Message, interrupted: Message): Message {
  const baseCount = revisionsOf(previous).length;
  const added = revisionsOf(interrupted).slice(baseCount);
  if (!added.length) return previous;
  const existing = previous.rolledBackRevisions ?? [];
  const seen = new Set(existing.map((r) => r.id));
  const recovered: Revision[] = [];
  for (const r of added) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    recovered.push({
      id: r.id,
      created: r.created,
      text: r.text,
      submitted: !!r.submitted,
      ...(!r.beforeDetached && r.before?.trim() && { before: r.before }),
      ...(r.materials?.length && {
        materials: r.materials.map((m) => m.message ? { ...m } : { ...m, reusable: false }),
      }),
    });
  }
  if (!recovered.length) return previous;
  return { ...previous, rolledBackRevisions: [...existing, ...recovered] };
}
