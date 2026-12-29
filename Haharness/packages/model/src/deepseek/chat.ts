import { Calls, encode, object as isObject } from '../functions.js';
import type { GeneratedMessage, MessageInput, ReasoningEffort } from '../message.js';
import type { Handler } from '@haharness/hacore';
import {
  ModelError,
  type GeneratedText,
  type GenerateTextInput,
  type PrefixCompletionOption,
  type ResponseFormat,
} from '../generate-text.js';
import { readEvents } from '../sse.js';
import { isReasoningEffort } from './catalog.js';
import { deepSeekFetch, deepSeekModel, normalizeApiKey, type DeepSeekDecodeContext } from './transport.js';

const defaultModel = deepSeekModel;

function resolveModel(raw?: string): string {
  if (raw === undefined) return defaultModel;
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!clean || /\s/.test(clean) || clean.length > 128) {
    throw new ModelError('模型标识无效。', 'MODEL_ERROR');
  }
  return clean;
}

function resolveThinking(thinking?: boolean, reasoningEffort?: ReasoningEffort): { enabled: boolean; effort?: Exclude<ReasoningEffort, 'off'> } {
  if (reasoningEffort !== undefined) {
    if (!isReasoningEffort(reasoningEffort)) {
      throw new ModelError('不支持的思考强度配置。', 'MODEL_ERROR');
    }
    if (thinking === false && reasoningEffort !== 'off') {
      throw new ModelError('思考开关与思考强度配置冲突。', 'MODEL_ERROR');
    }
    if (reasoningEffort === 'off') return { enabled: false };
    return { enabled: true, effort: reasoningEffort };
  }
  return { enabled: !!thinking };
}

export class OutputLimitError extends ModelError {}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function validateJsonOutputText(text: string): void {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new ModelError('DeepSeek JSON 输出为空。', 'MODEL_EMPTY');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new ModelError('DeepSeek 未返回合法完整的 JSON 结构。', 'MODEL_PROTOCOL_INVALID');
  }
  if (!isObject(parsed)) {
    throw new ModelError('DeepSeek JSON 输出必须是 JSON 对象结构。', 'MODEL_PROTOCOL_INVALID');
  }
}

function stripDuplicatedPrefix(text: string, prefix?: string): string {
  if (!prefix) return text;
  const out = text.startsWith(prefix) ? text.slice(prefix.length) : text;
  if (!out.trim()) {
    throw new ModelError('DeepSeek 前缀续写未返回新增续写内容。', 'MODEL_EMPTY');
  }
  return out;
}

function validateStructuredOptions(
  input: readonly Record<string, unknown>[],
  toolsCount: number,
  thinking: boolean,
  responseFormat?: ResponseFormat,
  prefixCompletion?: PrefixCompletionOption,
): { jsonMode: boolean; prefix?: { content: string; stop?: readonly string[] } } {
  if (responseFormat !== undefined && responseFormat !== 'text' && responseFormat !== 'json_object') {
    throw new ModelError('不支持的 responseFormat 选项。', 'MODEL_ERROR');
  }
  const jsonMode = responseFormat === 'json_object';
  let prefix: { content: string; stop?: readonly string[] } | undefined;

  if (prefixCompletion !== undefined) {
    if (typeof prefixCompletion.prefix !== 'string' || !prefixCompletion.prefix.trim() || prefixCompletion.prefix.length > 32_000) {
      throw new ModelError('对话前缀续写需要非空前缀文本（最多 32,000 字符）。', 'MODEL_ERROR');
    }
    let stop: string[] | undefined;
    if (prefixCompletion.stop !== undefined) {
      if (!Array.isArray(prefixCompletion.stop) || prefixCompletion.stop.length < 1 || prefixCompletion.stop.length > 4 ||
          prefixCompletion.stop.some((s) => typeof s !== 'string' || !s.length || s.length > 128)) {
        throw new ModelError('前缀续写 stop 参数须为 1 至 4 个非空字符串。', 'MODEL_ERROR');
      }
      stop = [...prefixCompletion.stop];
    }
    if (jsonMode) {
      throw new ModelError('暂不支持同时启用 JSON 输出与 Beta 对话前缀续写。', 'MODEL_ERROR');
    }
    if (toolsCount > 0) {
      throw new ModelError('Beta 对话前缀续写不支持携带工具调用。', 'MODEL_ERROR');
    }
    if (thinking) {
      throw new ModelError('Beta 对话前缀续写不支持开启深度思考模式。', 'MODEL_ERROR');
    }
    const last = input.at(-1);
    if (last && last.role === 'assistant') {
      throw new ModelError('启用前缀续写前，最后一条消息不能已经是助手消息。', 'MODEL_ERROR');
    }
    prefix = { content: prefixCompletion.prefix, ...(stop && { stop }) };
  }

  if (jsonMode) {
    const mentionsJson = input.some((msg) => {
      const c = msg.content;
      if (typeof c === 'string') return /json/i.test(c);
      if (Array.isArray(c)) {
        return c.some((part) => isObject(part) && typeof part.text === 'string' && /json/i.test(part.text));
      }
      return false;
    });
    if (!mentionsJson) {
      throw new ModelError('启用 JSON 输出时，系统或用户提示中必须明确提及 JSON。', 'MODEL_ERROR');
    }
  }

  return { jsonMode, ...(prefix && { prefix }) };
}

function readReply(
  data: unknown,
  calls = new Calls(new Map()),
  capture?: (part: string) => void,
  verify?: { jsonMode?: boolean; prefix?: string },
): GeneratedMessage {
  if (!isObject(data) || typeof data.model !== 'string' || !data.model.trim()) {
    throw new ModelError('DeepSeek 响应缺少模型标识。');
  }
  const choice: unknown = Array.isArray(data.choices) ? data.choices[0] : undefined;
  if (!isObject(choice) || !isObject(choice.message)) {
    throw new ModelError('DeepSeek 响应缺少消息。');
  }
  if (choice.finish_reason === 'length') {
    throw new ModelError('回复超出长度限制，请缩短问题或要求更简短的回答。', 'MODEL_TRUNCATED');
  }
  const { content, role } = choice.message;
  if (typeof choice.message.reasoning_content === 'string') capture?.(choice.message.reasoning_content);
  calls.add(choice.message.tool_calls, false);
  const toolCalls = calls.finish(choice.finish_reason);
  if (toolCalls && role === 'assistant' && (content == null || typeof content === 'string')) {
    return { ...complete(content ?? '', data.model, data.usage), toolCalls };
  }
  if (role !== 'assistant' || typeof content !== 'string' || !content.trim()) {
    throw new ModelError('DeepSeek 未返回完整的文本回复。', 'MODEL_EMPTY');
  }
  const finalText = stripDuplicatedPrefix(content, verify?.prefix);
  if (verify?.jsonMode) validateJsonOutputText(finalText);
  return complete(finalText, data.model, data.usage);
}

const marker = '<｜｜DSML';
function guardProtocol(text: string) {
  if (text.includes(marker)) throw new ModelError('模型没有正确发出工具调用，已停止。请重试或缩小范围。', 'MODEL_PROTOCOL_INVALID');
}

function complete(text: string, model: string, usage: unknown): GeneratedText {
  guardProtocol(text);
  const prompt = isObject(usage) ? usage.prompt_tokens : undefined;
  const tokens = isObject(usage) ? usage.total_tokens : undefined;
  const details = isObject(usage) && isObject(usage.prompt_tokens_details) ? usage.prompt_tokens_details : undefined;
  const cacheHit = isObject(usage)
    ? (nonNegativeInt(usage.prompt_cache_hit_tokens) ?? (details ? nonNegativeInt(details.cached_tokens) : undefined))
    : undefined;
  const cacheMiss = isObject(usage) ? nonNegativeInt(usage.prompt_cache_miss_tokens) : undefined;
  return {
    text,
    model,
    ...(typeof prompt === 'number' && Number.isSafeInteger(prompt) && prompt > 0 && { promptTokens: prompt }),
    ...(typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0
      ? { totalTokens: tokens } : {}),
    ...(cacheHit !== undefined && { cacheHitTokens: cacheHit }),
    ...(cacheMiss !== undefined && { cacheMissTokens: cacheMiss }),
  };
}

async function streamReply(
  response: Response,
  emit: (text: string) => void,
  calls = new Calls(new Map()),
  capture?: (part: string) => void,
  verify?: { jsonMode?: boolean; prefix?: string },
  control?: { signal?: AbortSignal; onProgress?: () => void },
): Promise<GeneratedMessage> {
  if (!response.body) throw new ModelError('DeepSeek 未返回数据流。');
  let text = '', held = '';
  let prefixPending = verify?.prefix ? '' : undefined;
  let name = '';
  let usage: unknown;
  let stopped = '';
  const safeEmit = (piece: string) => {
    if (!piece) return;
    if (prefixPending !== undefined && verify?.prefix) {
      prefixPending += piece;
      if (verify.prefix.startsWith(prefixPending) && prefixPending.length < verify.prefix.length) return;
      const out = prefixPending.startsWith(verify.prefix) ? prefixPending.slice(verify.prefix.length) : prefixPending;
      prefixPending = undefined;
      if (out) emit(out);
      return;
    }
    emit(piece);
  };
  for await (const event of readEvents(response.body, control?.signal)) {
    if (event === '[DONE]') {
      if (stopped && name) {
        if (held) safeEmit(held);
        if (prefixPending !== undefined) {
          const out = verify?.prefix && prefixPending.startsWith(verify.prefix)
            ? prefixPending.slice(verify.prefix.length)
            : prefixPending;
          prefixPending = undefined;
          if (out) emit(out);
        }
        const toolCalls = calls.finish(stopped);
        if (toolCalls) return { ...complete(text, name, usage), toolCalls };
        if (text.trim()) {
          const finalText = stripDuplicatedPrefix(text, verify?.prefix);
          if (verify?.jsonMode) validateJsonOutputText(finalText);
          return complete(finalText, name, usage);
        }
      }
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
    let progressed = false;
    if (typeof choice.delta.reasoning_content === 'string') {
      capture?.(choice.delta.reasoning_content);
      if (choice.delta.reasoning_content.trim()) progressed = true;
    }
    if (calls.add(choice.delta.tool_calls, true)) progressed = true;
    const { content } = choice.delta;
    if (typeof content === 'string' && content) {
      if (content.trim()) progressed = true;
      text += content;
      const next = held + content;
      guardProtocol(next);
      const last = next.lastIndexOf('<');
      held = last >= 0 && marker.startsWith(next.slice(last)) ? next.slice(last) : '';
      if (next.length > held.length) safeEmit(next.slice(0, next.length - held.length));
    }
    if (progressed) control?.onProgress?.();
    if (choice.finish_reason === 'length') throw new OutputLimitError('回复超出长度限制。', 'MODEL_TRUNCATED');
    if (choice.finish_reason != null) {
      if (choice.finish_reason !== 'stop' && choice.finish_reason !== 'tool_calls') throw new ModelError('回复异常中断。');
      stopped = choice.finish_reason;
    }
  }
  throw new ModelError('流式回复不完整，请重新发送。', stopped === 'stop' ? 'MODEL_EMPTY' : 'MODEL_NETWORK');
}

/** 一次调用只发送一次请求。密钥保留在实现内部，不进入契约或消息历史。 */
function transport(options: { apiKey: string }) {
  const key = normalizeApiKey(options.apiKey);

  return async function request<T>(input: Record<string, unknown>[], tools: unknown[], cancel: AbortSignal | undefined,
    stream: boolean, decode: (response: Response, context: DeepSeekDecodeContext) => Promise<T>,
    config: {
      model?: string;
      thinking?: boolean;
      effort?: Exclude<ReasoningEffort, 'off'>;
      responseFormat?: ResponseFormat;
      prefixCompletion?: PrefixCompletionOption;
    } = {}): Promise<T> {
    if (!input.length) throw new ModelError('至少需要一条消息。');
    const targetModel = resolveModel(config.model);
    const thinking = !!config.thinking;
    const { jsonMode, prefix } = validateStructuredOptions(
      input,
      tools.length,
      thinking,
      config.responseFormat,
      config.prefixCompletion,
    );
    const messages = prefix
      ? [...input, { role: 'assistant', content: prefix.content, prefix: true }]
      : input;
    const body: Record<string, unknown> = {
      model: targetModel,
      messages,
      thinking: { type: thinking ? 'enabled' : 'disabled' },
      stream,
      ...(thinking && config.effort ? { reasoning_effort: config.effort } : {}),
      ...(tools.length ? { tools } : {}),
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      ...(prefix?.stop?.length ? { stop: prefix.stop } : {}),
    };
    const idleTimeout = stream && thinking && (config.effort === 'high' || config.effort === 'max');
    return deepSeekFetch({
      apiKey: key,
      path: prefix ? '/beta/chat/completions' : '/chat/completions',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeoutMs: stream ? 180_000 : 60_000,
      ...(idleTimeout && { idleTimeout: true }),
      ...(cancel ? { signal: cancel } : {}),
    }, decode, (status) => {
      if (thinking && [400, 422].includes(status)) {
        return new ModelError('DeepSeek 未接受本轮深度思考或强度配置，请调整档位或关闭后重新发送。');
      }
      return undefined;
    });
  };
}

export function createDeepSeek(options: { apiKey: string }): Handler<GenerateTextInput, GeneratedText> {
  const request = transport(options);
  return ({ model: requestedModel, messages, responseFormat, prefixCompletion, signal, onDelta }) => {
    if (messages.some((m) => m.images?.length)) throw new ModelError('请通过结构化消息发送图片。');
    const input = messages.map(({ role, content }) => {
      if (!['system', 'user', 'assistant'].includes(role) || typeof content !== 'string' || !content.trim()) {
        throw new ModelError('消息需要有效角色和非空文本。');
      }
      return { role, content };
    });
    const verify = {
      ...(responseFormat === 'json_object' && { jsonMode: true }),
      ...(prefixCompletion && { prefix: prefixCompletion.prefix }),
    };
    return request(input, [], signal, !!onDelta, async (response, context) =>
      onDelta ? streamReply(response, onDelta, new Calls(new Map()), undefined, verify, { signal: context.signal, onProgress: context.touch })
        : readReply(await response.json(), new Calls(new Map()), undefined, verify),
      {
        ...(requestedModel !== undefined && { model: requestedModel }),
        ...(responseFormat !== undefined && { responseFormat }),
        ...(prefixCompletion !== undefined && { prefixCompletion }),
      });
  };
}

export function createDeepSeekMessages(options: { apiKey: string }): Handler<MessageInput, GeneratedMessage> {
  const request = transport(options);
  // 以本次执行持有的调用数组为键。协议片段只在同一工具链回传，不进入通用消息或持久化记录。
  const traces = new WeakMap<object, string>();
  return (message) => {
    const targetModel = resolveModel(message.model);
    const { enabled: thinkingEnabled, effort } = resolveThinking(message.thinking, message.reasoningEffort);
    const { input, functions, names } = encode(message);
    const trace = thinkingEnabled ? [] as string[] : undefined;
    const capture = (part: string) => {
      if (!trace || !part) return;
      if (!trace.length) message.onThinking?.();
      trace.push(part);
    };
    if (trace) message.messages.forEach((item, index) => {
      if ('toolCalls' in item) {
        const content = traces.get(item.toolCalls);
        if (content === undefined) throw new ModelError('深度思考的工具上下文已失效，请重新发送。');
        Object.assign(input[index]!, { reasoning_content: content });
      }
    });
    const calls = new Calls(names);
    const { signal, onDelta, responseFormat, prefixCompletion } = message;
    const verify = {
      ...(responseFormat === 'json_object' && { jsonMode: true }),
      ...(prefixCompletion && { prefix: prefixCompletion.prefix }),
    };
    return request(input, functions, signal, !!onDelta, async (response, context) => {
      const result = onDelta
        ? await streamReply(response, onDelta, calls, capture, verify, { signal: context.signal, onProgress: context.touch })
        : readReply(await response.json(), calls, capture, verify);
      if (trace && result.toolCalls) traces.set(result.toolCalls, trace.join(''));
      return result;
    }, {
      model: targetModel,
      thinking: thinkingEnabled,
      ...(effort && { effort }),
      ...(responseFormat !== undefined && { responseFormat }),
      ...(prefixCompletion !== undefined && { prefixCompletion }),
    });
  };
}
