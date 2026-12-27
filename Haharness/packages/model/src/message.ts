import { defineCapability } from '@haharness/hacore';
import type { GeneratedText, GenerateTextInput, TextMessage } from './generate-text.js';

export interface ToolCall {
  id: string;
  name: string;
  /** 保留模型的原始参数，以便协议回放和本地校验。 */
  arguments: string;
}
export interface ToolDescription {
  id: string;
  description: string;
  parameters: Readonly<Record<string, unknown>>;
}
export type ModelMessage = TextMessage |
  { role: 'assistant'; content: string; toolCalls: readonly ToolCall[] } |
  { role: 'tool'; callId: string; content: string };
export type ReasoningEffort = 'off' | 'low' | 'high' | 'max';

export interface MessageInput extends Omit<GenerateTextInput, 'messages'> {
  readonly model?: string;
  readonly thinking?: boolean;
  readonly reasoningEffort?: ReasoningEffort;
  readonly onThinking?: () => void;
  readonly messages: readonly ModelMessage[];
  readonly tools: readonly ToolDescription[];
}
export interface GeneratedMessage extends GeneratedText {
  toolCalls?: readonly ToolCall[];
}
export const generateMessage = defineCapability<MessageInput, GeneratedMessage>('model.generateMessage');

export interface WebRequest {
  kind: 'search' | 'read';
  text: string;
  signal: AbortSignal;
}
export interface WebResponse extends GeneratedText {
  pages: { title: string; url: string }[];
}
export const lookupWeb = defineCapability<WebRequest, WebResponse>('model.lookupWeb');

export interface VisionInspectInput {
  readonly images: readonly string[];
  readonly question: string;
  readonly model?: string;
  readonly signal?: AbortSignal;
}
export interface VisionInspectOutput {
  readonly text: string;
  readonly model: string;
  readonly promptTokens?: number;
  readonly totalTokens?: number;
}
export const inspectImage = defineCapability<VisionInspectInput, VisionInspectOutput>('model.inspectImage');
