import type { Handler } from '@haharness/hacore';
import { ModelError, type GeneratedText, type GenerateTextInput } from './generate-text.js';

const endpoint = 'https://api.deepseek.com/chat/completions';
const model = 'deepseek-flash';

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function readReply(data: unknown): GeneratedText {
  if (!isObject(data) || typeof data.model !== 'string' || !data.model.trim()) {
    throw new ModelError('DeepSeek 响应缺少模型标识。');
  }
  const choice: unknown = Array.isArray(data.choices) ? data.choices[0] : undefined;
  if (!isObject(choice) || !isObject(choice.message)) {
    throw new ModelError('DeepSeek 响应缺少消息。');
  }
  if (choice.finish_reason === 'length') {
    throw new ModelError('回复超出长度限制，请缩短问题或要求更简短的回答。');
  }
  const { content, role } = choice.message;
  if (choice.finish_reason !== 'stop' || role !== 'assistant' ||
      typeof content !== 'string' || !content.trim()) {
    throw new ModelError('DeepSeek 未返回完整的文本回复。');
  }
  const tokens = isObject(data.usage) ? data.usage.total_tokens : undefined;
  return {
    text: content,
    model: data.model,
    ...(typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0
      ? { totalTokens: tokens } : {}),
  };
}

function httpError(status: number): ModelError {
  const hints: Record<number, string> = {
    401: '请检查 API Key。',
    402: 'API 账户余额不足，请在 DeepSeek 开放平台检查余额。',
    429: '请求频率超过限制，请稍后再试。',
  };
  return new ModelError(`DeepSeek 请求失败（HTTP ${status}）。${hints[status] ?? ''}`);
}

/** 一次调用只发送一次请求。密钥保留在实现内部，不进入契约或消息历史。 */
export function createDeepSeek(options: { apiKey: string }): Handler<GenerateTextInput, GeneratedText> {
  const key = options.apiKey.trim();
  if (!key || /\s/.test(key)) {
    throw new ModelError('请在工程目录的 .env 或环境变量中设置 DEEPSEEK_API_KEY。');
  }

  return async ({ messages }) => {
    if (!messages.length) throw new ModelError('至少需要一条消息。');
    // 只发出契约中的文本字段，避免附带上层应用的本地数据。
    const input = messages.map(({ role, content }) => {
      if (!['system', 'user', 'assistant'].includes(role) ||
          typeof content !== 'string' || !content.trim()) {
        throw new ModelError('消息需要有效角色和非空文本。');
      }
      return { role, content };
    });

    const signal = AbortSignal.timeout(60_000);
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, messages: input, thinking: { type: 'disabled' }, stream: false,
        }),
        redirect: 'error',
        signal,
      });
    } catch {
      throw new ModelError(signal.aborted ? 'DeepSeek 请求超时。' : '无法连接 DeepSeek，请检查网络。');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw httpError(response.status);
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new ModelError(signal.aborted ? 'DeepSeek 请求超时。' : '无法解析 DeepSeek 响应。');
    }
    return readReply(data);
  };
}
