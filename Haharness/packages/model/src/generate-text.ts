import { defineCapability } from '@haharness/hacore';

export interface TextMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
  readonly images?: readonly string[];
}

export interface GenerateTextInput {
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

export class ModelError extends Error {
  override readonly name = 'ModelError';
}
