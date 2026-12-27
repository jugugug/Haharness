import { object as isObject } from '../functions.js';
import { ModelError, type ModelCode } from '../generate-text.js';
import { deepSeekFetch } from './transport.js';

export interface ModelEffortInfo {
  readonly supportedLevels: readonly string[];
  readonly defaultLevel?: string;
}

export interface ModelInfo {
  readonly id: string;
  readonly name?: string;
  readonly ownedBy?: string;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly inputModalities?: readonly string[];
  readonly outputModalities?: readonly string[];
  readonly effort?: ModelEffortInfo;
}

export interface BalanceInfo {
  readonly currency: string;
  readonly totalBalance: string;
  readonly grantedBalance?: string;
  readonly toppedUpBalance?: string;
}

export interface AccountBalance {
  readonly isAvailable: boolean;
  readonly balances: readonly BalanceInfo[];
}

export interface AccountVerification {
  readonly models: readonly ModelInfo[];
  readonly balance?: AccountBalance;
  readonly balanceError?: { readonly code: ModelCode; readonly message: string };
}

export interface AccountRequestOptions {
  readonly apiKey: string;
  readonly signal?: AbortSignal;
}

const accountTimeoutMs = 20_000;

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function stringList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item): item is string => typeof item === 'string' && !!item.trim())
    .map((item) => item.trim().toLowerCase());
  return list.length ? Array.from(new Set(list)) : undefined;
}

function parseModelEffort(value: unknown): ModelEffortInfo | undefined {
  if (!isObject(value) || !Array.isArray(value.supported_levels)) return undefined;
  const levels = Array.from(new Set(
    value.supported_levels
      .filter((item): item is string => typeof item === 'string' && !!item.trim())
      .map((item) => item.trim().toLowerCase()),
  ));
  const defaultLevel = typeof value.default_level === 'string' && value.default_level.trim()
    ? value.default_level.trim().toLowerCase()
    : undefined;
  return {
    supportedLevels: levels,
    ...(defaultLevel && { defaultLevel }),
  };
}

function balanceAmount(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const clean = value.trim();
    return /^-?\d+(?:\.\d+)?$/.test(clean) ? clean : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

/** 仅调用 GET /models 验证密钥并读取可用模型元数据，不触发聊天或推理计费。 */
export async function listDeepSeekModels(options: AccountRequestOptions): Promise<readonly ModelInfo[]> {
  return deepSeekFetch({
    apiKey: options.apiKey,
    path: '/models',
    method: 'GET',
    timeoutMs: accountTimeoutMs,
    ...(options.signal ? { signal: options.signal } : {}),
  }, async (response) => {
    const data: unknown = await response.json();
    if (!isObject(data) || !Array.isArray(data.data)) {
      throw new ModelError('DeepSeek 模型列表响应格式异常。', 'MODEL_PROTOCOL_INVALID');
    }
    const seen = new Set<string>();
    const models: ModelInfo[] = [];
    for (const item of data.data) {
      if (!isObject(item) || typeof item.id !== 'string') continue;
      const id = item.id.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : undefined;
      const ownedBy = typeof item.owned_by === 'string' && item.owned_by.trim() ? item.owned_by.trim() : undefined;
      const contextWindow = positiveInt(item.context_window);
      const maxOutputTokens = positiveInt(item.max_output_tokens);
      const inputModalities = stringList(item.input_modalities);
      const outputModalities = stringList(item.output_modalities);
      const effort = parseModelEffort(item.effort);
      models.push({
        id,
        ...(name && { name }),
        ...(ownedBy && { ownedBy }),
        ...(contextWindow !== undefined && { contextWindow }),
        ...(maxOutputTokens !== undefined && { maxOutputTokens }),
        ...(inputModalities && { inputModalities }),
        ...(outputModalities && { outputModalities }),
        ...(effort && { effort }),
      });
    }
    if (!models.length) {
      throw new ModelError('DeepSeek 未返回可用模型列表。', 'MODEL_PROTOCOL_INVALID');
    }
    return models;
  });
}

/** 调用 GET /user/balance 查询账户余额。字段缺失或格式异常时显式报错，不把缺失值显示成零。 */
export async function getDeepSeekBalance(options: AccountRequestOptions): Promise<AccountBalance> {
  return deepSeekFetch({
    apiKey: options.apiKey,
    path: '/user/balance',
    method: 'GET',
    timeoutMs: accountTimeoutMs,
    ...(options.signal ? { signal: options.signal } : {}),
  }, async (response) => {
    const data: unknown = await response.json();
    if (!isObject(data) || typeof data.is_available !== 'boolean' || !Array.isArray(data.balance_infos)) {
      throw new ModelError('DeepSeek 返回的余额信息缺失或格式异常。', 'MODEL_PROTOCOL_INVALID');
    }
    const balances: BalanceInfo[] = [];
    for (const entry of data.balance_infos) {
      if (!isObject(entry) || typeof entry.currency !== 'string' || !entry.currency.trim()) {
        throw new ModelError('DeepSeek 返回的币种余额信息不完整。', 'MODEL_PROTOCOL_INVALID');
      }
      const totalBalance = balanceAmount(entry.total_balance);
      if (totalBalance === undefined) {
        throw new ModelError('DeepSeek 返回的可用余额字段缺失。', 'MODEL_PROTOCOL_INVALID');
      }
      const grantedBalance = balanceAmount(entry.granted_balance);
      const toppedUpBalance = balanceAmount(entry.topped_up_balance);
      if (entry.granted_balance !== undefined && entry.granted_balance !== null && grantedBalance === undefined) {
        throw new ModelError('DeepSeek 返回的赠金余额格式异常。', 'MODEL_PROTOCOL_INVALID');
      }
      if (entry.topped_up_balance !== undefined && entry.topped_up_balance !== null && toppedUpBalance === undefined) {
        throw new ModelError('DeepSeek 返回的充值余额格式异常。', 'MODEL_PROTOCOL_INVALID');
      }
      balances.push({
        currency: entry.currency.trim().toUpperCase(),
        totalBalance,
        ...(grantedBalance !== undefined && { grantedBalance }),
        ...(toppedUpBalance !== undefined && { toppedUpBalance }),
      });
    }
    if (!balances.length && data.is_available) {
      throw new ModelError('DeepSeek 未返回币种余额明细。', 'MODEL_PROTOCOL_INVALID');
    }
    return { isAvailable: data.is_available, balances };
  });
}

/** 先验证 GET /models，再读取 GET /user/balance。余额单独失败时保留模型结果并带回错误，不伪造零余额。 */
export async function verifyDeepSeekAccount(options: AccountRequestOptions): Promise<AccountVerification> {
  const models = await listDeepSeekModels(options);
  try {
    const balance = await getDeepSeekBalance(options);
    return { models, balance };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (error instanceof ModelError && error.code === 'MODEL_AUTH') throw error;
    const balanceError = error instanceof ModelError
      ? { code: error.code, message: error.message }
      : { code: 'MODEL_ERROR' as const, message: '无法获取 DeepSeek 余额。' };
    return { models, balanceError };
  }
}
