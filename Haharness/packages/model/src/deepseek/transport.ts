import { ModelError } from '../generate-text.js';

export const deepSeekOrigin = 'https://api.deepseek.com';
export const deepSeekModel = 'deepseek-flash';

export function normalizeApiKey(apiKey: string): string {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!key || /\s/.test(key)) {
    throw new ModelError('请先在“设置 → 模型 → DeepSeek”配置 API Key，或在环境变量 / .env 中设置 DEEPSEEK_API_KEY。', 'MODEL_AUTH');
  }
  return key;
}

export function httpError(status: number): ModelError {
  if (status === 401 || status === 403) {
    return new ModelError(`DeepSeek 鉴权失败（HTTP ${status}）。请检查 API Key 是否有效。`, 'MODEL_AUTH');
  }
  if (status === 402) {
    return new ModelError('DeepSeek 账户余额不足（HTTP 402）。请在 DeepSeek 开放平台检查余额。', 'MODEL_BALANCE');
  }
  if (status === 429) {
    return new ModelError('DeepSeek 请求频率超过限制（HTTP 429）。请稍后再试。', 'MODEL_RATE_LIMIT');
  }
  if (status >= 500) {
    return new ModelError(`DeepSeek 服务暂时不可用（HTTP ${status}）。请稍后重试。`, 'MODEL_SERVER');
  }
  return new ModelError(`DeepSeek 请求失败（HTTP ${status}）。`, 'MODEL_ERROR');
}

export interface DeepSeekFetchOptions {
  readonly apiKey: string;
  readonly path: string;
  readonly method: 'GET' | 'POST';
  readonly body?: RequestInit['body'];
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly origin?: string;
}

export async function deepSeekFetch<T>(
  options: DeepSeekFetchOptions,
  decode: (response: Response) => Promise<T>,
  onHttpError?: (status: number) => ModelError | undefined,
): Promise<T> {
  const key = normalizeApiKey(options.apiKey);
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const cancel = options.signal;
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  const failure = (fallback: string) => new ModelError(
    cancel?.aborted ? '已停止生成。' : timeout.aborted ? 'DeepSeek 请求超时。' : fallback,
    timeout.aborted ? 'MODEL_TIMEOUT' : 'MODEL_NETWORK',
  );
  if (signal.aborted) throw failure('请求已取消。');
  const url = (options.origin ?? deepSeekOrigin) + options.path;
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(options.headers ?? {}),
      },
      ...(options.body !== undefined ? { body: options.body } : {}),
      redirect: 'error',
      signal,
    });
  } catch {
    throw failure('无法连接 DeepSeek，请检查网络。');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw onHttpError?.(response.status) ?? httpError(response.status);
  }
  try {
    return await decode(response);
  } catch (error) {
    if (!signal.aborted && error instanceof ModelError) throw error;
    throw failure('无法解析 DeepSeek 响应。');
  }
}
