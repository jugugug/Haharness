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
  /** 为 true 时按连续无有效进展计时（由 decode 调用 touch 刷新）；否则按单次请求总时长计时。 */
  readonly idleTimeout?: boolean;
  readonly signal?: AbortSignal;
  readonly origin?: string;
}

export interface DeepSeekDecodeContext {
  readonly signal: AbortSignal;
  readonly touch: () => void;
}

function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export async function deepSeekFetch<T>(
  options: DeepSeekFetchOptions,
  decode: (response: Response, context: DeepSeekDecodeContext) => Promise<T>,
  onHttpError?: (status: number) => ModelError | undefined,
): Promise<T> {
  const key = normalizeApiKey(options.apiKey);
  const cancel = options.signal;
  const timeout = new AbortController();
  const signal = cancel ? AbortSignal.any([cancel, timeout.signal]) : timeout.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const resetTimer = () => {
    clearTimeout(timer);
    if (signal.aborted) return;
    timer = setTimeout(() => timeout.abort(), options.timeoutMs);
    timer.unref?.();
  };
  const touch = options.idleTimeout ? resetTimer : () => {};
  const failure = (fallback: string) => new ModelError(
    cancel?.aborted ? '已停止生成。' : timeout.signal.aborted ? 'DeepSeek 请求超时。' : fallback,
    timeout.signal.aborted && !cancel?.aborted ? 'MODEL_TIMEOUT' : 'MODEL_NETWORK',
  );
  if (signal.aborted) throw failure('请求已取消。');
  resetTimer();
  const url = (options.origin ?? deepSeekOrigin) + options.path;
  try {
    let response: Response;
    try {
      response = await untilAbort(fetch(url, {
        method: options.method,
        headers: {
          Authorization: `Bearer ${key}`,
          ...(options.headers ?? {}),
        },
        ...(options.body !== undefined ? { body: options.body } : {}),
        redirect: 'error',
        signal,
      }), signal);
    } catch {
      throw failure('无法连接 DeepSeek，请检查网络。');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw onHttpError?.(response.status) ?? httpError(response.status);
    }
    if (signal.aborted) {
      await response.body?.cancel().catch(() => {});
      throw failure('无法解析 DeepSeek 响应。');
    }
    try {
      const result = await untilAbort(decode(response, { signal, touch }), signal);
      if (signal.aborted) throw failure('无法解析 DeepSeek 响应。');
      return result;
    } catch (error) {
      if (!signal.aborted && error instanceof ModelError) throw error;
      throw failure('无法解析 DeepSeek 响应。');
    }
  } finally {
    clearTimeout(timer);
  }
}
