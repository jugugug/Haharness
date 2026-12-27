import type { RunContext } from '@haharness/hacore';
import {
  ModelError,
  recognizeOcr,
  searchImages,
  synthesizeSpeech,
  transcribeAudio,
  type ImageSearchHit,
  type OcrPurpose,
  type TtsAudioFormat,
  type TtsVoiceId,
} from '@haharness/model';

import { extractVisibleSpeechText } from './speech-text.js';

const imageDataUrlRe = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+=*)$/;

export interface MediaExecOptions {
  readonly signal?: AbortSignal;
  readonly isRevoked?: () => boolean;
}

function normalizeExecOptions(signalOrOptions?: AbortSignal | MediaExecOptions): MediaExecOptions {
  if (!signalOrOptions) return {};
  if (signalOrOptions instanceof AbortSignal) return { signal: signalOrOptions };
  return signalOrOptions;
}

function assertMediaActive(exec: MediaExecOptions): void {
  if (exec.isRevoked?.()) {
    throw new ModelError('操作已停止：DeepSeek 密钥已被删除，未继续使用旧凭据。', 'MODEL_ERROR');
  }
  if (exec.signal?.aborted) {
    throw new ModelError('已停止生成。', 'MODEL_NETWORK');
  }
}

function unwrapMediaError(error: unknown): unknown {
  if (error instanceof ModelError) return error;
  if (error instanceof Error && 'cause' in error && error.cause instanceof ModelError) {
    return error.cause;
  }
  return error;
}

export interface HostImageSearchInput {
  readonly confirmed: boolean;
  readonly imageDataUrl: string;
  readonly query?: string;
  readonly count?: number;
}

export interface HostImageSearchOutput {
  readonly results: readonly ImageSearchHit[];
}

/**
 * 宿主侧显式「以图搜图」执行入口。
 * 必须具备明确的外发确认 confirmed=true，仅发送用户选中的单张图片（不含对话历史或其他文件），
 * 绝不绕过普通文件↔联网互斥规则，且不自动下载/加载第三方图片资源。
 */
export async function runHostImageSearch(
  core: RunContext,
  input: HostImageSearchInput,
  signalOrOptions?: AbortSignal | MediaExecOptions,
): Promise<HostImageSearchOutput> {
  const exec = normalizeExecOptions(signalOrOptions);
  assertMediaActive(exec);
  if (!input.confirmed) {
    throw new ModelError('以图搜图需要明确确认外发授权，未发送图片。', 'MODEL_ERROR');
  }
  if (!core.has(searchImages)) {
    throw new ModelError('当前未装配 DeepSeek 图片搜索服务。', 'MODEL_ERROR');
  }
  const url = typeof input.imageDataUrl === 'string' ? input.imageDataUrl.trim() : '';
  if (!imageDataUrlRe.test(url)) {
    throw new ModelError('请选择本地已解析的图片后再执行以图搜图。', 'MODEL_ERROR');
  }
  const query = typeof input.query === 'string' && input.query.trim()
    ? input.query.trim().slice(0, 500)
    : undefined;
  const count = input.count !== undefined ? Math.max(1, Math.min(10, Math.trunc(input.count))) : 6;
  let response;
  try {
    response = await core.run(searchImages, {
      kind: 'image_to_image',
      imageDataUrl: url,
      ...(query && { query }),
      count,
      ...(exec.signal ? { signal: exec.signal } : {}),
    });
  } catch (err) {
    assertMediaActive(exec);
    throw unwrapMediaError(err);
  }
  assertMediaActive(exec);
  return { results: response.results };
}

export interface HostOcrPageInput {
  readonly location: string;
  readonly imageUrl?: string;
}

export interface HostOcrInput {
  readonly confirmed: boolean;
  readonly title: string;
  readonly purpose?: OcrPurpose;
  readonly pages: readonly HostOcrPageInput[];
}

export type OcrPageStatus = 'ok' | 'truncated' | 'empty' | 'incomplete' | 'failed';

export interface HostOcrPageOutput {
  readonly location: string;
  readonly status: OcrPageStatus;
  readonly text: string;
  readonly finishReason?: string;
  readonly error?: string;
}

export interface HostOcrOutput {
  readonly purpose: OcrPurpose;
  readonly pages: readonly HostOcrPageOutput[];
  readonly complete: boolean;
  readonly okCount: number;
  readonly incompleteCount: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

function extForMime(mime: string): string {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  return 'jpg';
}

/**
 * 宿主侧显式 OCR 文字识别入口。
 * 严格只发送用户勾选的已隔离单页图片字节，绝不上传含未勾选页面的整份文档；
 * 无法提取单页图片时明确说明限制，保留原有页码位置与来源信息；
 * 对截断（finish_reason=length）、空结果、不完整页及多页部分失败逐页标明状态，绝不静默视作完整成功。
 */
export async function runHostOcr(
  core: RunContext,
  input: HostOcrInput,
  signalOrOptions?: AbortSignal | MediaExecOptions,
): Promise<HostOcrOutput> {
  const exec = normalizeExecOptions(signalOrOptions);
  assertMediaActive(exec);
  if (!input.confirmed) {
    throw new ModelError('OCR 文字识别需要明确确认外发授权，未发送任何页面。', 'MODEL_ERROR');
  }
  if (!core.has(recognizeOcr)) {
    throw new ModelError('当前未装配 DeepSeek OCR 服务。', 'MODEL_ERROR');
  }
  if (!Array.isArray(input.pages) || input.pages.length < 1 || input.pages.length > 8) {
    throw new ModelError('每次 OCR 仅支持选择 1 至 8 页图片或扫描页。', 'MODEL_ERROR');
  }
  const purpose: OcrPurpose = input.purpose === 'rich_layout_recognition' ? 'rich_layout_recognition' : 'text_recognition';
  const baseTitle = (typeof input.title === 'string' ? input.title.trim() : 'image')
    .replace(/\.[^.]+$/, '')
    .replace(/[/\\:\0]/g, '_')
    .slice(0, 80) || 'image';

  // 先全量校验所选页面均具备独立图片载荷，防止半途外发或回退上传整份文档
  const decoded: { location: string; mimeType: string; bytes: Uint8Array; fileName: string }[] = [];
  for (let i = 0; i < input.pages.length; i++) {
    const page = input.pages[i]!;
    const location = typeof page.location === 'string' && page.location.trim() ? page.location.trim().slice(0, 120) : `第 ${i + 1} 页`;
    const match = typeof page.imageUrl === 'string' ? imageDataUrlRe.exec(page.imageUrl.trim()) : null;
    if (!match) {
      throw new ModelError(
        `所选片段「${location}」不是独立的图片或扫描页；为避免外发未勾选页面，系统不会上传整份原文件，请直接使用本地解析正文。`,
        'MODEL_ERROR',
      );
    }
    const mimeType = match[1]!;
    const bytes = new Uint8Array(Buffer.from(match[2]!, 'base64'));
    if (!bytes.byteLength) {
      throw new ModelError(`所选片段「${location}」图片数据为空。`, 'MODEL_ERROR');
    }
    decoded.push({
      location,
      mimeType,
      bytes,
      fileName: `${baseTitle}-p${i + 1}.${extForMime(mimeType)}`,
    });
  }

  const results: HostOcrPageOutput[] = [];
  let inputTokens = 0;
  let outputTokens = 0;
  let hasInputTokens = false;
  let hasOutputTokens = false;
  let firstFatalErr: unknown;

  for (const item of decoded) {
    assertMediaActive(exec);
    let res;
    try {
      res = await core.run(recognizeOcr, {
        fileName: item.fileName,
        mimeType: item.mimeType,
        bytes: item.bytes,
        purpose,
        ...(exec.signal ? { signal: exec.signal } : {}),
      });
    } catch (err) {
      assertMediaActive(exec);
      const unwrapped = unwrapMediaError(err);
      if (unwrapped instanceof ModelError && (unwrapped.code === 'MODEL_AUTH' || unwrapped.code === 'MODEL_BALANCE')) {
        throw unwrapped;
      }
      if (decoded.length === 1) throw unwrapped;
      firstFatalErr ??= unwrapped;
      results.push({
        location: item.location,
        status: 'failed',
        text: '',
        error: unwrapped instanceof ModelError ? unwrapped.message : '该页 OCR 识别失败，已保留原图。',
      });
      continue;
    }
    assertMediaActive(exec);
    const finishReasons = res.pages.map((p) => p.finishReason).filter((r): r is string => !!r);
    const hasLength = finishReasons.some((r) => r === 'length');
    const unexpectedReason = finishReasons.find((r) => r !== 'stop' && r !== 'length');
    const missingSubPages = res.pageCount > res.pages.length;
    const combined = res.pages.map((p) => p.text.trim()).filter(Boolean).join('\n\n');

    let status: OcrPageStatus;
    let finishReason: string | undefined = res.pages.at(-1)?.finishReason;
    let error: string | undefined;

    if (hasLength) {
      status = 'truncated';
      finishReason = 'length';
      error = '识别结果因长度限制被截断（finish_reason: length），已保留原图，未将不完整内容替换为正文。';
    } else if (missingSubPages || unexpectedReason) {
      status = 'incomplete';
      finishReason = unexpectedReason ?? finishReason;
      error = missingSubPages
        ? `服务端返回页数不完整（${res.pages.length}/${res.pageCount}），已保留原图。`
        : `识别未正常结束（finish_reason: ${unexpectedReason}），已保留原图。`;
    } else if (!combined) {
      status = 'empty';
      error = '未识别到有效文字内容，已保留原图。';
    } else {
      status = 'ok';
    }

    results.push({
      location: item.location,
      status,
      text: combined,
      ...(finishReason && { finishReason }),
      ...(error && { error }),
    });
    if (res.inputTokens !== undefined) {
      inputTokens += res.inputTokens;
      hasInputTokens = true;
    }
    if (res.outputTokens !== undefined) {
      outputTokens += res.outputTokens;
      hasOutputTokens = true;
    }
  }

  const okCount = results.filter((r) => r.status === 'ok').length;
  const failedCount = results.filter((r) => r.status === 'failed').length;
  if (failedCount === results.length && firstFatalErr) {
    throw firstFatalErr;
  }

  return {
    purpose,
    pages: results,
    complete: okCount === results.length,
    okCount,
    incompleteCount: results.length - okCount,
    ...(hasInputTokens && { inputTokens }),
    ...(hasOutputTokens && { outputTokens }),
  };
}

export interface HostAsrInput {
  readonly confirmed: boolean;
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface HostAsrOutput {
  readonly text: string;
  readonly durationMs?: number;
  readonly requestId?: string;
}

/**
 * 宿主侧显式语音识别入口。
 * 必须由用户明确选择音频或主动录制后确认外发，不向 Agent 开放，也不自动发送草稿或授予任何提及权限。
 */
export async function runHostAsr(
  core: RunContext,
  input: HostAsrInput,
  signalOrOptions?: AbortSignal | MediaExecOptions,
): Promise<HostAsrOutput> {
  const exec = normalizeExecOptions(signalOrOptions);
  assertMediaActive(exec);
  if (!input.confirmed) {
    throw new ModelError('语音识别需要明确确认外发授权，未发送任何音频。', 'MODEL_ERROR');
  }
  if (!core.has(transcribeAudio)) {
    throw new ModelError('当前未装配 DeepSeek 语音识别服务。', 'MODEL_ERROR');
  }
  const fileName = typeof input.fileName === 'string' && input.fileName.trim()
    ? input.fileName.trim().slice(0, 160)
    : 'recording.wav';
  const mimeType = typeof input.mimeType === 'string' && input.mimeType.trim()
    ? input.mimeType.trim().slice(0, 80)
    : 'audio/wav';
  if (!(input.bytes instanceof Uint8Array) || !input.bytes.byteLength) {
    throw new ModelError('音频内容为空，无法识别。', 'MODEL_ERROR');
  }
  let res;
  try {
    res = await core.run(transcribeAudio, {
      fileName,
      mimeType,
      bytes: input.bytes,
      ...(exec.signal ? { signal: exec.signal } : {}),
    });
  } catch (err) {
    assertMediaActive(exec);
    throw unwrapMediaError(err);
  }
  assertMediaActive(exec);
  return {
    text: res.text,
    ...(res.durationMs !== undefined && { durationMs: res.durationMs }),
    ...(res.requestId && { requestId: res.requestId }),
  };
}

export interface HostTtsInput {
  readonly confirmed: boolean;
  readonly text: string;
  readonly voiceId?: TtsVoiceId;
  readonly format?: TtsAudioFormat;
  readonly filterMarkdown?: boolean;
}

export interface HostTtsOutput {
  readonly audio: Uint8Array;
  readonly format: TtsAudioFormat;
  readonly mimeType: string;
}

/**
 * 宿主侧显式语音合成入口。
 * 仅发送用户明确选定的可见正文，不向 Agent 开放，不附带思考过程或工具协议内容。
 */
export async function runHostTts(
  core: RunContext,
  input: HostTtsInput,
  signalOrOptions?: AbortSignal | MediaExecOptions,
): Promise<HostTtsOutput> {
  const exec = normalizeExecOptions(signalOrOptions);
  assertMediaActive(exec);
  if (!input.confirmed) {
    throw new ModelError('语音朗读需要明确确认外发授权，未发送任何文本。', 'MODEL_ERROR');
  }
  if (!core.has(synthesizeSpeech)) {
    throw new ModelError('当前未装配 DeepSeek 语音合成服务。', 'MODEL_ERROR');
  }
  const cleanText = typeof input.text === 'string' ? extractVisibleSpeechText(input.text) : '';
  if (!cleanText) {
    throw new ModelError('当前回答没有可朗读的可见正文。', 'MODEL_ERROR');
  }
  const voiceId: TtsVoiceId = input.voiceId === 'tide' ? 'tide' : 'stella';
  const format: TtsAudioFormat = input.format === 'pcm' ? 'pcm' : 'wav';
  let res;
  try {
    res = await core.run(synthesizeSpeech, {
      text: cleanText,
      voiceId,
      format,
      filterMarkdown: input.filterMarkdown ?? false,
      ...(exec.signal ? { signal: exec.signal } : {}),
    });
  } catch (err) {
    assertMediaActive(exec);
    throw unwrapMediaError(err);
  }
  assertMediaActive(exec);
  return {
    audio: res.audio,
    format: res.format,
    mimeType: res.mimeType,
  };
}
