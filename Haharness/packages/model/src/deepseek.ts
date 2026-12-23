import type { Handler } from '@haharness/hacore';
import { ModelError, type GeneratedText, type GenerateTextInput } from './generate-text.js';
import { readEvents } from './sse.js';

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
  return complete(content, data.model, data.usage);
}

function complete(text: string, model: string, usage: unknown): GeneratedText {
  const tokens = isObject(usage) ? usage.total_tokens : undefined;
  return {
    text,
    model,
    ...(typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0
      ? { totalTokens: tokens } : {}),
  };
}

async function streamReply(response: Response, emit: (text: string) => void): Promise<GeneratedText> {
  if (!response.body) throw new ModelError('DeepSeek 未返回数据流。');
  let text = '';
  let name = '';
  let usage: unknown;
  let stopped = false;
  for await (const event of readEvents(response.body)) {
    if (event === '[DONE]') {
      if (stopped && name && text.trim()) return complete(text, name, usage);
      break;
    }
    const chunk: unknown = JSON.parse(event);
    if (!isObject(chunk) || !Array.isArray(chunk.choices)) {
      throw new ModelError('DeepSeek 返回了无效的流式数据。');
    }
    if (typeof chunk.model === 'string') name = chunk.model;
    if (chunk.usage) usage = chunk.usage;
    if (!chunk.choices.length) continue;
    const choice: unknown = chunk.choices[0];
    if (!isObject(choice) || !isObject(choice.delta) || stopped) {
      throw new ModelError('DeepSeek 返回了无效的消息片段。');
    }
    const { content } = choice.delta;
    if (typeof content === 'string' && content) {
      text += content;
      emit(content);
    }
    if (choice.finish_reason === 'length') throw new ModelError('回复超出长度限制。');
    if (choice.finish_reason != null) {
      if (choice.finish_reason !== 'stop') throw new ModelError('回复异常中断。');
      stopped = true;
    }
  }
  throw new ModelError('流式回复不完整，请重新发送。');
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

  return async ({ messages, signal: cancel, onDelta }) => {
    if (!messages.length) throw new ModelError('至少需要一条消息。');
    // 只发出契约中的文本字段，避免附带上层应用的本地数据。
    const input = messages.map(({ role, content }) => {
      if (!['system', 'user', 'assistant'].includes(role) ||
          typeof content !== 'string' || !content.trim()) {
        throw new ModelError('消息需要有效角色和非空文本。');
      }
      return { role, content };
    });

    const timeout = AbortSignal.timeout(onDelta ? 180_000 : 60_000);
    const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
    const failure = (fallback: string) => new ModelError(
      cancel?.aborted ? '已停止生成。' : timeout.aborted ? 'DeepSeek 请求超时。' : fallback,
    );
    if (signal.aborted) throw failure('请求已取消。');
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, messages: input, thinking: { type: 'disabled' }, stream: Boolean(onDelta),
        }),
        redirect: 'error',
        signal,
      });
    } catch {
      throw failure('无法连接 DeepSeek，请检查网络。');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw httpError(response.status);
    }
    try {
      if (onDelta) return await streamReply(response, onDelta);
      return readReply(await response.json());
    } catch (error) {
      if (!signal.aborted && error instanceof ModelError) throw error;
      throw failure('无法解析 DeepSeek 响应。');
    }
  };
}
