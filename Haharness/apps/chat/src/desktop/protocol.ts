import type { Reference, NotebookState, Mutation, Section, MemoryWriteConfirmation } from '@haharness/memory/profile';
import type { DeepSeekModelId, ImageSearchHit, OcrPurpose, ReasoningEffort, TtsAudioFormat, TtsVoiceId } from '@haharness/model';
export { ABOUT_PROFILE_ID, categories, memoryCategories, suggestedSection, selectAboutMemories, DEFAULT_ABOUT_BUDGET,
  type Category, type Section, type ClearScope, type Reference, type Note,
  type Preferences, type NotebookState, type Mutation, type AboutSelection, type MemoryWriteConfirmation } from '@haharness/memory/profile';
export type { DeepSeekModelId, ImageSearchHit, OcrPurpose, ReasoningEffort, TtsAudioFormat, TtsVoiceId };

export interface Segment {
  location: string;
  text: string;
  imageUrl?: string;
}

export interface Material {
  reusable?: boolean;
  location?: string;
  imageUrl?: string;
  /** 内部附件分组标识（随机 UUID，仅用于区分独立文件与归属同一文件的多片段，不泄露本地路径且不发送给模型）。 */
  attachment?: string;
  title: string;
  text: string;
  message?: string;
}

export interface RecoveredPart extends Material {
  key: string;
  segments?: Segment[];
  selected?: number[];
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
  assistVision?: boolean;
  /** 接受本条追加前已向用户展示的公开回答片段（不含内部推理与工具协议）。 */
  before?: string;
  /** 关联资料已删除，before 仅保留供本地查看，禁止外发或跨会话检索。 */
  beforeDetached?: boolean;
  /** 是否已向模型提交。未提交时仅在异常状态提示。 */
  submitted?: boolean;
}

export type Intervention =
  | { type: 'pause' | 'resume' }
  | { type: 'supplement'; text: string; materials?: Material[]; mentions?: Mention[]; web?: boolean; skipFiles?: boolean; assistVision?: boolean }
  | { type: 'approve' | 'reject'; ticket: string };

export type Diagnostic = { revision?: number } & ((import('@haharness/loop').TraceEvent & { context?: number; compressed?: number }) |
  { kind: 'control'; action: Intervention['type']; step: number });
import type { Mention, Choice, TaskSnapshot } from '@haharness/ability';
export type { Mention, Choice, TaskSnapshot };
export interface Progress {
  research?: import('@haharness/ability').ResearchProgress;
  excess?: { requested: number; remaining: number }[];
  trace?: Diagnostic[];
  rounds?: (import('@haharness/loop').RoundUsage & {
    applied: number; startAction: number; firstStep: number; started: number; ended?: number;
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
  approval?:
    | { ticket: string; note: string; updated: number }
    | { ticket: string; memory: MemoryWriteConfirmation }
    | { ticket: string; choice: Choice; reason: string };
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
  thinkingEffort?: ReasoningEffort;
  thinkingConfirmed?: boolean;
  requestedModel?: string;
  assistVision?: boolean;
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
  actions?: { committed?: boolean; query?: string; title: string; summary: string; status: 'pending' | 'success' | 'failed'; elapsed?: number; auxiliary?: string; tokens?: number }[];
  memoryChanges?: { label: string; added?: string; section?: Section; forgotten?: boolean }[];
  pages?: { url: string; title: string }[];
  addedNote?: string;
  privateTurn?: boolean;
  cursor?: { tool: string; nextOffset: number };
  resumeLength?: number;
  model?: string;
  totalTokens?: number;
  cacheHitTokens?: number;
  cacheMissTokens?: number;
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
  | { type: 'send'; mentions?: Mention[]; question: string; skipFiles?: boolean; web?: boolean; assistVision?: boolean; thinking?: boolean; thinkingEffort?: ReasoningEffort; model?: string; materials?: Material[] }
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

export type CredentialSource = 'saved' | 'env' | 'dotenv' | 'none';

export interface AccountModelEffortInfo {
  supportedLevels: string[];
  defaultLevel?: string;
}

export interface AccountModelInfo {
  id: string;
  name?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  inputModalities?: string[];
  effort?: AccountModelEffortInfo;
}

export interface AccountBalanceItem {
  currency: string;
  totalBalance: string;
  grantedBalance?: string;
  toppedUpBalance?: string;
}

export interface AccountBalanceState {
  isAvailable: boolean;
  balances: AccountBalanceItem[];
}

export interface ModelOption {
  id: DeepSeekModelId;
  label: string;
  shortLabel: string;
  available: boolean;
  verified: boolean;
  effortVerified?: boolean;
  supportsImage: boolean;
  efforts: ReasoningEffort[];
  defaultEffort?: ReasoningEffort;
  contextWindow?: number;
  maxOutputTokens?: number;
}

export interface AccountStatus {
  configured: boolean;
  source: CredentialSource;
  masked?: string;
  savedExists: boolean;
  savedCorrupted?: boolean;
  fallbackSource: 'env' | 'dotenv' | 'none';
  encryptionAvailable: boolean;
  models: AccountModelInfo[];
  availableModels: ModelOption[];
  balance?: AccountBalanceState;
  balanceError?: { code: string; message: string };
  checkedAt?: number;
  activeTasks: number;
}

export interface VerifyKeyResult {
  ok: boolean;
  masked?: string;
  models?: AccountModelInfo[];
  balance?: AccountBalanceState;
  balanceError?: { code: string; message: string };
  error?: { code: string; message: string };
}

export interface SaveKeyResult {
  ok: boolean;
  error?: { code: string; message: string };
  status: AccountStatus;
}

export interface DeleteKeyResult {
  deleted: boolean;
  blockedByActiveTasks?: number;
  status: AccountStatus;
}

export interface ImageSearchByImageInput {
  confirmed: boolean;
  imageDataUrl: string;
  query?: string;
  count?: number;
}

export interface ImageSearchByImageResult {
  results: ImageSearchHit[];
}

export interface OcrRecognizeInput {
  confirmed: boolean;
  title: string;
  purpose?: OcrPurpose;
  pages: { location: string; imageUrl?: string }[];
}

export type OcrPageStatus = 'ok' | 'truncated' | 'empty' | 'incomplete' | 'failed';

export interface OcrRecognizeResult {
  purpose: OcrPurpose;
  pages: { location: string; status: OcrPageStatus; text: string; finishReason?: string; error?: string }[];
  complete: boolean;
  okCount: number;
  incompleteCount: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface AsrTranscribeInput {
  confirmed: boolean;
  fileName: string;
  mimeType: string;
  bytes: ArrayBuffer | Uint8Array;
}

export interface AsrTranscribeResult {
  text: string;
  durationMs?: number;
  requestId?: string;
}

export interface TtsSynthesizeInput {
  confirmed: boolean;
  text: string;
  voiceId?: TtsVoiceId;
  format?: TtsAudioFormat;
  filterMarkdown?: boolean;
}

export interface TtsSynthesizeResult {
  audio: Uint8Array;
  format: TtsAudioFormat;
  mimeType: string;
}

export interface Desktop {
  accountStatus(): Promise<AccountStatus>;
  accountVerify(apiKey: string): Promise<VerifyKeyResult>;
  accountSave(apiKey: string): Promise<SaveKeyResult>;
  accountRefresh(): Promise<AccountStatus & { refreshError?: { code: string; message: string } }>;
  accountDelete(options?: { stopActive?: boolean }): Promise<DeleteKeyResult>;
  imageSearchByImage(opId: string, input: ImageSearchByImageInput): Promise<ImageSearchByImageResult>;
  recognizeOcr(opId: string, input: OcrRecognizeInput): Promise<OcrRecognizeResult>;
  transcribeAudio(opId: string, input: AsrTranscribeInput): Promise<AsrTranscribeResult>;
  synthesizeSpeech(opId: string, input: TtsSynthesizeInput): Promise<TtsSynthesizeResult>;
  setMicArmed(armed: boolean): Promise<void>;
  cancelMediaOp(opId: string): Promise<void>;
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

// 修订保存在回答上，跨会话检索和遗忘都把追加正文归给原问题。
export function historyQuestion(question: string, reply: Message) {
  return [question, ...revisionsOf(reply).map(r => r.text)].join('\n');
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

/**
 * 将回滚恢复记录中的扁平资料还原为草稿附件列表：
 * - 严格保持原始排列顺序，绝不按文件名、内容或相邻位置静默合并或重排。
 * - 仅将相邻且携带相同非空内部 attachment 分组标识（且标题一致）的非引用片段归属为同一多片段文件附件。
 * - 对缺少 attachment 的旧版记录采取保守策略：每项非引用资料作为独立附件按原序恢复，确保顺序与内容完整。
 */
export function restoreRecoveredParts(materials: readonly Material[] = []): { parts: RecoveredPart[]; hasLocalFiles: boolean } {
  const parts: RecoveredPart[] = [];
  let lastFile: { attachment: string; title: string; segments: Segment[] } | undefined;
  let hasLocalFiles = false;
  for (const m of materials) {
    if (m.message) {
      lastFile = undefined;
      parts.push({ title: m.title, text: m.text, message: m.message, key: crypto.randomUUID() });
      continue;
    }
    hasLocalFiles = true;
    const seg: Segment = {
      location: m.location ?? (m.imageUrl ? '图片' : '已选片段'),
      text: m.text,
      ...(m.imageUrl && { imageUrl: m.imageUrl }),
    };
    if (m.attachment && lastFile && lastFile.attachment === m.attachment && lastFile.title === m.title) {
      lastFile.segments.push(seg);
    } else {
      const segments: Segment[] = [seg];
      parts.push({ key: crypto.randomUUID(), title: m.title, text: '', segments });
      lastFile = m.attachment ? { attachment: m.attachment, title: m.title, segments } : undefined;
    }
  }
  for (const part of parts) {
    if (part.segments) part.selected = part.segments.map((_, idx) => idx);
  }
  return { parts, hasLocalFiles };
}
