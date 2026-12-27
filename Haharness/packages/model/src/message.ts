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
export interface WebPage {
  title: string;
  url: string;
  snippet?: string;
  siteName?: string;
  publishedAt?: string;
}
export interface WebResponse extends GeneratedText {
  pages: WebPage[];
  mode?: 'search' | 'fetch';
}
export const lookupWeb = defineCapability<WebRequest, WebResponse>('model.lookupWeb');

export interface ImageSearchRegion {
  readonly xMin: number;
  readonly yMin: number;
  readonly xMax: number;
  readonly yMax: number;
}
export type ImageSearchRequest =
  | {
      readonly kind: 'text_to_image';
      readonly query: string;
      readonly count?: number;
      readonly signal?: AbortSignal;
    }
  | {
      readonly kind: 'image_to_image';
      readonly imageDataUrl: string;
      readonly query?: string;
      readonly count?: number;
      readonly region?: ImageSearchRegion;
      readonly signal?: AbortSignal;
    };
export interface ImageSearchHit {
  readonly title: string;
  readonly pageUrl: string;
  readonly siteName?: string;
  readonly publishedAt?: string;
  readonly snippet?: string;
  readonly imageUrl?: string;
  readonly alt?: string;
  readonly width?: number;
  readonly height?: number;
}
export interface ImageSearchResponse {
  readonly kind: 'text_to_image' | 'image_to_image';
  readonly results: readonly ImageSearchHit[];
}
export const searchImages = defineCapability<ImageSearchRequest, ImageSearchResponse>('model.searchImages');

export type OcrPurpose = 'text_recognition' | 'rich_layout_recognition';
export interface OcrRequest {
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly purpose?: OcrPurpose;
  readonly signal?: AbortSignal;
}
export interface OcrPage {
  readonly index: number;
  readonly text: string;
  readonly finishReason?: string;
}
export interface OcrResponse {
  readonly id?: string;
  readonly purpose: OcrPurpose;
  readonly pageCount: number;
  readonly pages: readonly OcrPage[];
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}
export const recognizeOcr = defineCapability<OcrRequest, OcrResponse>('model.recognizeOcr');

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

export interface AudioTranscribeRequest {
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly signal?: AbortSignal;
}
export interface AudioTranscribeResponse {
  readonly requestId?: string;
  readonly text: string;
  readonly durationMs?: number;
}
export const transcribeAudio = defineCapability<AudioTranscribeRequest, AudioTranscribeResponse>('model.transcribeAudio');

export type TtsVoiceId = 'stella' | 'tide';
export type TtsAudioFormat = 'wav' | 'pcm';
export interface SpeechSynthesizeRequest {
  readonly text: string;
  readonly voiceId?: TtsVoiceId;
  readonly format?: TtsAudioFormat;
  readonly filterMarkdown?: boolean;
  readonly signal?: AbortSignal;
}
export interface SpeechSynthesizeResponse {
  readonly audio: Uint8Array;
  readonly format: TtsAudioFormat;
  readonly mimeType: string;
}
export const synthesizeSpeech = defineCapability<SpeechSynthesizeRequest, SpeechSynthesizeResponse>('model.synthesizeSpeech');
