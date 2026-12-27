import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assemble, type Runtime, type Source } from '@haharness/hacore';
import {
  getDeepSeekModelSpec,
  isDeepSeekModelId,
  isEffortSupported,
  ModelError,
  resolveDeepSeekModels,
  verifyDeepSeekAccount,
  type AccountBalance,
  type AccountVerification,
  type ModelInfo,
  type ReasoningEffort,
} from '@haharness/model';
import { createRuntimeSource, readExternalConfig, type ExternalConfig } from '../runtime.js';
import type {
  AccountBalanceState,
  AccountModelInfo,
  AccountStatus,
  CredentialSource,
  DeleteKeyResult,
  ModelOption,
  SaveKeyResult,
  VerifyKeyResult,
} from './protocol.js';
import { chatSources } from './sources.js';

export interface SafeCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(blob: Buffer): string;
}

interface StoredAccountFile {
  version: 1;
  encryptedKey?: string;
  masked?: string;
  fingerprint?: string;
  savedAt?: number;
  models?: AccountModelInfo[];
  balance?: AccountBalanceState;
  checkedAt?: number;
}

export function maskApiKey(raw: string): string {
  const key = raw.trim();
  if (!key) return '';
  if (key.length >= 12 && key.startsWith('sk-')) return 'sk-••••' + key.slice(-4);
  if (key.length >= 10) return '••••' + key.slice(-4);
  return '••••••••';
}

function fingerprint(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

const effortLabelMap: Record<ReasoningEffort, string> = {
  off: '关闭',
  low: '低',
  high: '高',
  max: '最高',
};

function toModelInfo(list: readonly ModelInfo[]): AccountModelInfo[] {
  return list.map((m) => ({
    id: m.id,
    ...(m.name && { name: m.name }),
    ...(m.contextWindow !== undefined && { contextWindow: m.contextWindow }),
    ...(m.maxOutputTokens !== undefined && { maxOutputTokens: m.maxOutputTokens }),
    ...(m.inputModalities?.length && { inputModalities: [...m.inputModalities] }),
    ...(m.effort && {
      effort: {
        supportedLevels: [...m.effort.supportedLevels],
        ...(m.effort.defaultLevel && { defaultLevel: m.effort.defaultLevel }),
      },
    }),
  }));
}

function toBalanceState(balance: AccountBalance): AccountBalanceState {
  return {
    isAvailable: balance.isAvailable,
    balances: balance.balances.map((item) => ({
      currency: item.currency,
      totalBalance: item.totalBalance,
      ...(item.grantedBalance !== undefined && { grantedBalance: item.grantedBalance }),
      ...(item.toppedUpBalance !== undefined && { toppedUpBalance: item.toppedUpBalance }),
    })),
  };
}

function validateInputKey(raw: string): string {
  if (typeof raw !== 'string') {
    throw new ModelError('请输入有效的 DeepSeek API Key。', 'MODEL_AUTH');
  }
  const key = raw.trim();
  if (!key || /\s/.test(key) || key.length > 512 || key.includes('\0')) {
    throw new ModelError('API Key 格式无效，请检查是否包含空白或非法字符。', 'MODEL_AUTH');
  }
  return key;
}

function toSafeError(error: unknown): { code: string; message: string } {
  if (error instanceof ModelError) return { code: error.code, message: error.message };
  return { code: 'MODEL_ERROR', message: '操作失败，请检查网络连接和配置后重试。' };
}

export interface AccountManagerOptions {
  readonly filePath: string;
  readonly cipher: SafeCipher;
  readonly sources?: readonly Source[];
  readonly readExternal?: () => ExternalConfig;
  readonly activeTasks?: () => number;
  readonly stopActiveTasks?: () => void;
  readonly verifyAccount?: (options: { apiKey: string; signal?: AbortSignal }) => Promise<AccountVerification>;
}

/**
 * 宿主侧 DeepSeek 账户与凭据管理器。
 * 密钥永不进入聊天库、Notebook、草稿、日志或 Agent 工具目录；
 * 每次配置生效都会新建 Runtime 并原子切换，在途任务沿用原 Runtime，不混用两套凭据。
 */
export class DeepSeekAccountManager {
  private readonly filePath: string;
  private readonly cipher: SafeCipher;
  private readonly sources: readonly Source[];
  private readonly readExternal: () => ExternalConfig;
  private readonly activeTasks: () => number;
  private readonly stopActiveTasks: () => void;
  private readonly verifyAccount: (options: { apiKey: string; signal?: AbortSignal }) => Promise<AccountVerification>;

  private savedKey = '';
  private savedExists = false;
  private savedCorrupted = false;
  private savedMasked = '';
  private cachedFingerprint = '';
  private models: AccountModelInfo[] = [];
  private modelsVerified = false;
  private balance: AccountBalanceState | undefined;
  private balanceError: { code: string; message: string } | undefined;
  private checkedAt: number | undefined;

  private configVersion = 0;
  private deleteEpoch = 0;
  private saveSeq = 0;
  private refreshSeq = 0;
  private pendingSave: AbortController | undefined;
  private pendingRefresh: AbortController | undefined;
  private currentRuntime: Runtime;
  private runtimeKey = '';

  constructor(options: AccountManagerOptions) {
    this.filePath = options.filePath;
    this.cipher = options.cipher;
    this.sources = options.sources ?? chatSources;
    this.readExternal = options.readExternal ?? (() => readExternalConfig());
    this.activeTasks = options.activeTasks ?? (() => 0);
    this.stopActiveTasks = options.stopActiveTasks ?? (() => {});
    this.verifyAccount = options.verifyAccount ?? verifyDeepSeekAccount;

    this.loadFromDisk();
    const initialKey = this.resolveActive().apiKey;
    this.currentRuntime = this.buildRuntime(initialKey);
    this.runtimeKey = initialKey;
  }

  private buildRuntime(apiKey: string): Runtime {
    return assemble([createRuntimeSource(() => ({ apiKey })), ...this.sources]);
  }

  private loadFromDisk() {
    this.savedKey = '';
    this.savedExists = false;
    this.savedCorrupted = false;
    this.savedMasked = '';
    if (!existsSync(this.filePath)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
    } catch {
      this.savedExists = true;
      this.savedCorrupted = true;
      return;
    }
    if (!parsed || typeof parsed !== 'object') {
      this.savedExists = true;
      this.savedCorrupted = true;
      return;
    }
    const rec = parsed as Partial<StoredAccountFile>;
    if (typeof rec.encryptedKey === 'string' && rec.encryptedKey.length > 0) {
      this.savedExists = true;
      if (!this.cipher.isAvailable()) {
        this.savedCorrupted = true;
        return;
      }
      try {
        const decrypted = this.cipher.decrypt(Buffer.from(rec.encryptedKey, 'base64')).trim();
        if (!decrypted || /\s/.test(decrypted)) {
          this.savedCorrupted = true;
          return;
        }
        this.savedKey = decrypted;
        this.savedMasked = maskApiKey(decrypted);
        const fp = fingerprint(decrypted);
        if (rec.fingerprint === fp) {
          this.cachedFingerprint = fp;
          if (Array.isArray(rec.models) && rec.models.length > 0) {
            this.models = rec.models;
            this.modelsVerified = true;
          }
          if (rec.balance) this.balance = rec.balance;
          if (typeof rec.checkedAt === 'number') this.checkedAt = rec.checkedAt;
        }
      } catch {
        this.savedCorrupted = true;
      }
    }
  }

  private persistSaved(key: string, models: AccountModelInfo[], balance: AccountBalanceState | undefined, checkedAt: number) {
    if (!this.cipher.isAvailable()) {
      throw new ModelError('当前系统不支持安全凭据加密存储，无法保存密钥（未写入明文）。请通过环境变量或 .env 配置。', 'MODEL_ERROR');
    }
    let encrypted: Buffer;
    try {
      encrypted = this.cipher.encrypt(key);
    } catch {
      throw new ModelError('加密保存密钥失败（未写入明文）。请检查系统凭据服务状态。', 'MODEL_ERROR');
    }
    const payload: StoredAccountFile = {
      version: 1,
      encryptedKey: encrypted.toString('base64'),
      masked: maskApiKey(key),
      fingerprint: fingerprint(key),
      savedAt: Date.now(),
      models,
      ...(balance ? { balance } : {}),
      checkedAt,
    };
    const dir = dirname(this.filePath);
    mkdirSync(dir, { recursive: true });
    const temp = join(dir, `.deepseek-account-${process.pid}-${Date.now()}.tmp`);
    writeFileSync(temp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, this.filePath);
  }

  private removeStoredFile() {
    if (existsSync(this.filePath)) {
      rmSync(this.filePath, { force: true });
    }
  }

  private resolveActive(): { apiKey: string; source: CredentialSource; fallbackSource: 'env' | 'dotenv' | 'none' } {
    const external = this.readExternal();
    if (this.savedKey) {
      return { apiKey: this.savedKey, source: 'saved', fallbackSource: external.source };
    }
    if (external.apiKey) {
      return { apiKey: external.apiKey, source: external.source, fallbackSource: external.source };
    }
    return { apiKey: '', source: 'none', fallbackSource: 'none' };
  }

  /** 若外部配置发生变化（未保存本机密钥时）同步刷新活跃 Runtime 并清理旧账号缓存。 */
  private syncExternalIfNeeded() {
    const active = this.resolveActive();
    if (active.apiKey !== this.runtimeKey) {
      this.configVersion++;
      this.pendingRefresh?.abort();
      this.pendingRefresh = undefined;
      this.currentRuntime = this.buildRuntime(active.apiKey);
      this.runtimeKey = active.apiKey;
    }
    const activeFp = active.apiKey ? fingerprint(active.apiKey) : '';
    if (activeFp !== this.cachedFingerprint) {
      this.cachedFingerprint = activeFp;
      this.models = [];
      this.modelsVerified = false;
      this.balance = undefined;
      this.balanceError = undefined;
      this.checkedAt = undefined;
    }
    return active;
  }

  runtime(): Runtime {
    this.syncExternalIfNeeded();
    return this.currentRuntime;
  }

  /** 仅在显式删除本机密钥时递增，用于拦截在途独立媒体服务的后续分页或迟到结果，不影响更换密钥时的 Runtime 隔离。 */
  credentialDeletionEpoch(): number {
    return this.deleteEpoch;
  }

  availableModels(): ModelOption[] {
    this.syncExternalIfNeeded();
    return resolveDeepSeekModels(this.modelsVerified ? this.models : undefined).map((item) => ({
      ...item,
      efforts: [...item.efforts],
    }));
  }

  checkModel(modelId: string, effort?: ReasoningEffort, thinking?: boolean): { ok: boolean; reason?: string } {
    if (!isDeepSeekModelId(modelId)) {
      return { ok: false, reason: `不支持的模型「${modelId}」，请重新选择可用模型。` };
    }
    const list = this.availableModels();
    const matched = list.find((item) => item.id === modelId);
    if (!matched || !matched.available) {
      const label = getDeepSeekModelSpec(modelId).label;
      return { ok: false, reason: `当前账户暂不可用模型 ${label}，请重新选择可用模型或在“设置 → 模型”刷新模型列表。` };
    }
    if (effort !== undefined && !isEffortSupported(matched, effort)) {
      const supported = matched.efforts.map((e) => effortLabelMap[e]).join(' / ');
      return {
        ok: false,
        reason: `模型 ${matched.label} 当前不支持「${effortLabelMap[effort]}」思考强度（支持：${supported}），请调整思考强度或切换模型。`,
      };
    }
    if (effort === undefined && thinking && !matched.efforts.some((e) => e !== 'off')) {
      return {
        ok: false,
        reason: `模型 ${matched.label} 当前不支持开启深度思考，请关闭深度思考或切换模型。`,
      };
    }
    return { ok: true };
  }

  supportsImage(modelId: string): boolean {
    const matched = this.availableModels().find((item) => item.id === modelId);
    return matched ? matched.supportsImage : getDeepSeekModelSpec(modelId).defaultInputModalities.includes('image');
  }

  status(): AccountStatus {
    const active = this.syncExternalIfNeeded();
    return {
      configured: !!active.apiKey,
      source: active.source,
      ...(active.apiKey && { masked: active.source === 'saved' ? this.savedMasked : maskApiKey(active.apiKey) }),
      savedExists: this.savedExists,
      ...(this.savedCorrupted && { savedCorrupted: true }),
      fallbackSource: active.fallbackSource,
      encryptionAvailable: this.cipher.isAvailable(),
      models: structuredClone(this.models),
      availableModels: this.availableModels(),
      ...(this.balance && { balance: structuredClone(this.balance) }),
      ...(this.balanceError && { balanceError: { ...this.balanceError } }),
      ...(this.checkedAt !== undefined && { checkedAt: this.checkedAt }),
      activeTasks: this.activeTasks(),
    };
  }

  /** 仅验证新密钥，不写入磁盘、不替换当前配置或余额。 */
  async verify(rawKey: string): Promise<VerifyKeyResult> {
    let key: string;
    try {
      key = validateInputKey(rawKey);
    } catch (error) {
      return { ok: false, error: toSafeError(error) };
    }
    try {
      const result = await this.verifyAccount({ apiKey: key });
      return {
        ok: true,
        masked: maskApiKey(key),
        models: toModelInfo(result.models),
        ...(result.balance && { balance: toBalanceState(result.balance) }),
        ...(result.balanceError && { balanceError: { ...result.balanceError } }),
      };
    } catch (error) {
      return { ok: false, error: toSafeError(error) };
    }
  }

  /** 验证并加密保存新密钥，先构建新 Runtime 再原子切换；失败或被并发新操作覆盖时不破坏原配置。 */
  async save(rawKey: string): Promise<SaveKeyResult> {
    let key: string;
    try {
      key = validateInputKey(rawKey);
    } catch (error) {
      return { ok: false, error: toSafeError(error), status: this.status() };
    }
    if (!this.cipher.isAvailable()) {
      return {
        ok: false,
        error: {
          code: 'MODEL_ERROR',
          message: '当前系统不支持安全凭据加密存储，无法保存密钥（未写入明文）。请通过环境变量或 .env 配置。',
        },
        status: this.status(),
      };
    }

    const mySaveSeq = ++this.saveSeq;
    this.pendingSave?.abort();
    const controller = new AbortController();
    this.pendingSave = controller;

    let result: AccountVerification;
    try {
      result = await this.verifyAccount({ apiKey: key, signal: controller.signal });
    } catch (error) {
      if (this.pendingSave === controller) this.pendingSave = undefined;
      return { ok: false, error: toSafeError(error), status: this.status() };
    }

    if (this.pendingSave === controller) this.pendingSave = undefined;
    // 并发保护：若验证期间已被更新的保存或删除操作取代，绝不回写迟到结果。
    if (mySaveSeq !== this.saveSeq || controller.signal.aborted) {
      return {
        ok: false,
        error: { code: 'MODEL_ERROR', message: '配置已更新，本次旧请求已忽略。' },
        status: this.status(),
      };
    }

    const models = toModelInfo(result.models);
    const balance = result.balance ? toBalanceState(result.balance) : undefined;
    const balanceError = result.balanceError ? { ...result.balanceError } : undefined;
    const checkedAt = Date.now();

    let nextRuntime: Runtime;
    try {
      nextRuntime = this.buildRuntime(key);
      this.persistSaved(key, models, balance, checkedAt);
    } catch (error) {
      return { ok: false, error: toSafeError(error), status: this.status() };
    }

    this.configVersion++;
    this.pendingRefresh?.abort();
    this.pendingRefresh = undefined;
    this.savedKey = key;
    this.savedExists = true;
    this.savedCorrupted = false;
    this.savedMasked = maskApiKey(key);
    this.cachedFingerprint = fingerprint(key);
    this.models = models;
    this.modelsVerified = true;
    this.balance = balance;
    this.balanceError = balanceError;
    this.checkedAt = checkedAt;
    this.currentRuntime = nextRuntime;
    this.runtimeKey = key;

    return { ok: true, status: this.status() };
  }

  /** 手动刷新当前生效密钥的可用模型与余额。若期间配置变更，丢弃迟到响应，不串用旧账户余额。 */
  async refresh(): Promise<AccountStatus & { refreshError?: { code: string; message: string } }> {
    const active = this.syncExternalIfNeeded();
    if (!active.apiKey) {
      return {
        ...this.status(),
        refreshError: { code: 'MODEL_AUTH', message: '尚未配置 DeepSeek API Key。' },
      };
    }

    const myConfigVersion = this.configVersion;
    const myRefreshSeq = ++this.refreshSeq;
    const activeFp = fingerprint(active.apiKey);
    this.pendingRefresh?.abort();
    const controller = new AbortController();
    this.pendingRefresh = controller;

    try {
      const result = await this.verifyAccount({ apiKey: active.apiKey, signal: controller.signal });
      if (this.pendingRefresh === controller) this.pendingRefresh = undefined;
      // 迟到保护：配置版本变更或被更新的刷新取代时丢弃
      if (myConfigVersion !== this.configVersion || myRefreshSeq !== this.refreshSeq || controller.signal.aborted) {
        return this.status();
      }
      this.cachedFingerprint = activeFp;
      this.models = toModelInfo(result.models);
      this.modelsVerified = true;
      this.balance = result.balance ? toBalanceState(result.balance) : undefined;
      this.balanceError = result.balanceError ? { ...result.balanceError } : undefined;
      this.checkedAt = Date.now();
      if (active.source === 'saved' && this.savedKey && this.cipher.isAvailable()) {
        try {
          this.persistSaved(this.savedKey, this.models, this.balance, this.checkedAt);
        } catch { /* 刷新元数据落盘失败不覆盖内存中已验证密钥 */ }
      }
      return this.status();
    } catch (error) {
      if (this.pendingRefresh === controller) this.pendingRefresh = undefined;
      if (myConfigVersion !== this.configVersion || myRefreshSeq !== this.refreshSeq || controller.signal.aborted) {
        return this.status();
      }
      const err = toSafeError(error);
      this.balance = undefined;
      this.balanceError = err;
      this.checkedAt = Date.now();
      return { ...this.status(), refreshError: err };
    }
  }

  /** 删除本机保存的密钥。存在在途任务且未明确同意停止时先阻断并返回提示，防止暗中继续使用旧缓存。 */
  remove(options?: { stopActive?: boolean }): DeleteKeyResult {
    if (!this.savedExists) {
      return { deleted: false, status: this.status() };
    }
    const running = this.activeTasks();
    if (running > 0 && !options?.stopActive) {
      return { deleted: false, blockedByActiveTasks: running, status: this.status() };
    }

    this.saveSeq++;
    this.configVersion++;
    this.deleteEpoch++;
    this.pendingSave?.abort();
    this.pendingSave = undefined;
    this.pendingRefresh?.abort();
    this.pendingRefresh = undefined;

    if (running > 0 && options?.stopActive) {
      this.stopActiveTasks();
    }

    this.removeStoredFile();
    this.savedKey = '';
    this.savedExists = false;
    this.savedCorrupted = false;
    this.savedMasked = '';
    this.cachedFingerprint = '';
    this.models = [];
    this.modelsVerified = false;
    this.balance = undefined;
    this.balanceError = undefined;
    this.checkedAt = undefined;

    const nextActive = this.resolveActive();
    this.currentRuntime = this.buildRuntime(nextActive.apiKey);
    this.runtimeKey = nextActive.apiKey;
    this.cachedFingerprint = nextActive.apiKey ? fingerprint(nextActive.apiKey) : '';

    return { deleted: true, status: this.status() };
  }
}
