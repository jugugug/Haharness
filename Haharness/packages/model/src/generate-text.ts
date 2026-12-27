import { defineCapability } from '@haharness/hacore';

export interface TextMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
  readonly images?: readonly string[];
}

export type ResponseFormat = 'text' | 'json_object';

export interface PrefixCompletionOption {
  readonly prefix: string;
  readonly stop?: readonly string[];
}

export interface GenerateTextInput {
  readonly model?: string;
  readonly messages: readonly TextMessage[];
  /** 显式结构化输出模式；默认不启用，启用 'json_object' 时会校验提示与最终 JSON 对象结构。 */
  readonly responseFormat?: ResponseFormat;
  /** 显式 Beta 对话前缀续写选项；隔离走 /beta/chat/completions，默认关闭。 */
  readonly prefixCompletion?: PrefixCompletionOption;
  /** 提供回调时按增量生成。最终结果仍包含完整文本和用量。 */
  readonly onDelta?: (text: string) => void;
  readonly signal?: AbortSignal;
}

export interface GeneratedText {
  readonly text: string;
  readonly model: string;
  readonly promptTokens?: number;
  readonly totalTokens?: number;
  readonly cacheHitTokens?: number;
  readonly cacheMissTokens?: number;
}

export const generateText = defineCapability<GenerateTextInput, GeneratedText>('model.generateText');

export type ModelCode = 'MODEL_PROTOCOL_INVALID' | 'MODEL_TIMEOUT' | 'MODEL_NETWORK' | 'MODEL_EMPTY' |
  'MODEL_RATE_LIMIT' | 'MODEL_AUTH' | 'MODEL_BALANCE' | 'MODEL_SERVER' | 'MODEL_TRUNCATED' | 'MODEL_ERROR' |
  'LOOP_BUDGET_EXHAUSTED' | 'CONTEXT_OVERFLOW';
export class ModelError extends Error {
  constructor(message: string, readonly code: ModelCode = 'MODEL_ERROR') { super(message); }
  override readonly name = 'ModelError';
}
