import { defineCapability } from '@haharness/hacore';

export interface TextMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface GenerateTextInput {
  readonly messages: readonly TextMessage[];
}

export interface GeneratedText {
  readonly text: string;
  readonly model: string;
  readonly totalTokens?: number;
}

export const generateText = defineCapability<GenerateTextInput, GeneratedText>('model.generateText');

export class ModelError extends Error {
  override readonly name = 'ModelError';
}
