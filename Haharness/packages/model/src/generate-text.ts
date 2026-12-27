import { defineCapability } from '@haharness/hacore';

export interface TextMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
  readonly images?: readonly string[];
}

export interface GenerateTextInput {
  readonly model?: string;
  readonly messages: readonly TextMessage[];
  /** 提供回调时按增量生成。最终结果仍包含完整文本和用量。 */
  readonly onDelta?: (text: string) => void;
  readonly signal?: AbortSignal;
}

export interface GeneratedText {
  readonly text: string;
  readonly model: string;
  readonly promptTokens?: number;
  readonly totalTokens?: number;
}

export const generateText = defineCapability<GenerateTextInput, GeneratedText>('model.generateText');

export type ModelCode = 'MODEL_PROTOCOL_INVALID' | 'MODEL_TIMEOUT' | 'MODEL_NETWORK' | 'MODEL_EMPTY' |
  'MODEL_RATE_LIMIT' | 'MODEL_AUTH' | 'MODEL_BALANCE' | 'MODEL_SERVER' | 'MODEL_TRUNCATED' | 'MODEL_ERROR' |
  'LOOP_BUDGET_EXHAUSTED' | 'CONTEXT_OVERFLOW';
export class ModelError extends Error {
  constructor(message: string, readonly code: ModelCode = 'MODEL_ERROR') { super(message); }
  override readonly name = 'ModelError';
}
