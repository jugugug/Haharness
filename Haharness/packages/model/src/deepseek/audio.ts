import type { Handler } from '@haharness/hacore';
import { object as isObject } from '../functions.js';
import { ModelError } from '../generate-text.js';
import type {
  AudioTranscribeRequest,
  AudioTranscribeResponse,
  SpeechSynthesizeRequest,
  SpeechSynthesizeResponse,
  TtsAudioFormat,
  TtsVoiceId,
} from '../message.js';
import { deepSeekFetch, normalizeApiKey } from './transport.js';

const maxAsrBytes = 8 * 1024 * 1024;
const maxAsrSeconds = 120;
const supportedWavSampleRates = new Set([8000, 16000, 22050, 24000, 32000, 44100, 48000]);

function ascii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  for (let i = start; i < start + len && i < bytes.byteLength; i++) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function validateWav(bytes: Uint8Array): void {
  if (bytes.byteLength < 44 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') {
    throw new ModelError('WAV 音频头无效，请提供 16-bit PCM WAV 或 Ogg Opus 音频。', 'MODEL_ERROR');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  let audioFormat: number | undefined;
  let channels: number | undefined;
  let sampleRate: number | undefined;
  let bitsPerSample: number | undefined;
  let dataSize: number | undefined;

  while (offset + 8 <= bytes.byteLength) {
    const chunkId = ascii(bytes, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    if (chunkId === 'fmt ' && chunkSize >= 16 && bodyStart + 16 <= bytes.byteLength) {
      audioFormat = view.getUint16(bodyStart, true);
      channels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
    } else if (chunkId === 'data') {
      dataSize = Math.min(chunkSize, Math.max(0, bytes.byteLength - bodyStart));
    }
    const advance = 8 + chunkSize + (chunkSize % 2);
    if (advance <= 8) break;
    offset += advance;
  }

  if (audioFormat !== 1 || bitsPerSample !== 16 || !channels || !sampleRate) {
    throw new ModelError('WAV 仅支持 16-bit PCM 编码格式。', 'MODEL_ERROR');
  }
  if (!supportedWavSampleRates.has(sampleRate)) {
    throw new ModelError(`不支持的 WAV 采样率（${sampleRate} Hz），支持 8000 至 48000 Hz 常用采样率。`, 'MODEL_ERROR');
  }
  if (dataSize === undefined || dataSize < 2) {
    throw new ModelError('WAV 音频内容为空。', 'MODEL_ERROR');
  }
  const bytesPerSec = sampleRate * channels * (bitsPerSample / 8);
  const seconds = dataSize / bytesPerSec;
  if (seconds > maxAsrSeconds + 0.5) {
    throw new ModelError('语音时长超过 120 秒上限，请分段录制或裁剪后重试。', 'MODEL_ERROR');
  }
}

function validateAsrInput(request: AudioTranscribeRequest): { fileName: string; mimeType: string } {
  const fileName = typeof request.fileName === 'string'
    ? request.fileName.replace(/[/\\:\0]/g, '_').trim().slice(0, 160)
    : '';
  if (!fileName) throw new ModelError('音频文件名无效。', 'MODEL_ERROR');
  if (!(request.bytes instanceof Uint8Array) || !request.bytes.byteLength) {
    throw new ModelError('音频内容为空。', 'MODEL_ERROR');
  }
  if (request.bytes.byteLength > maxAsrBytes) {
    throw new ModelError('音频超过 8 MiB 上限，请缩短时长或压缩后重试。', 'MODEL_ERROR');
  }

  const head = ascii(request.bytes, 0, 4);
  if (head === 'RIFF') {
    validateWav(request.bytes);
    return { fileName, mimeType: 'audio/wav' };
  }
  if (head === 'OggS') {
    const lowerMime = (request.mimeType || '').toLowerCase();
    const lowerName = fileName.toLowerCase();
    const validOgg = lowerMime.includes('ogg') || lowerMime.includes('opus') ||
      lowerName.endsWith('.ogg') || lowerName.endsWith('.opus');
    if (!validOgg) {
      throw new ModelError('请提供 16-bit PCM WAV 或 Ogg Opus 格式音频。', 'MODEL_ERROR');
    }
    return { fileName, mimeType: 'audio/ogg' };
  }
  throw new ModelError('暂不支持该音频格式，仅支持 16-bit PCM WAV 或 Ogg Opus。', 'MODEL_ERROR');
}

/**
 * 独立语音识别服务（POST /v1/tools/asr）。
 * 仅在宿主收到用户明确操作后调用，不暴露给 Agent 工具目录。
 */
export function createDeepSeekAsr(options: { apiKey: string }): Handler<AudioTranscribeRequest, AudioTranscribeResponse> {
  const key = normalizeApiKey(options.apiKey);

  return async (request) => {
    const { fileName, mimeType } = validateAsrInput(request);
    const form = new FormData();
    const copy = new Uint8Array(request.bytes.byteLength);
    copy.set(request.bytes);
    form.append('file', new Blob([copy], { type: mimeType }), fileName);

    return deepSeekFetch({
      apiKey: key,
      path: '/v1/tools/asr',
      method: 'POST',
      body: form,
      timeoutMs: 60_000,
      ...(request.signal ? { signal: request.signal } : {}),
    }, async (response) => {
      const data: unknown = await response.json();
      if (!isObject(data) || typeof data.text !== 'string') {
        throw new ModelError('DeepSeek 语音识别响应格式异常。', 'MODEL_PROTOCOL_INVALID');
      }
      const text = data.text.trim();
      if (!text) {
        throw new ModelError('未识别到清晰语音内容，请重新录制或检查音频。', 'MODEL_EMPTY');
      }
      const requestId = typeof data.request_id === 'string' && data.request_id.trim()
        ? data.request_id.trim()
        : undefined;
      const durationMs = typeof data.duration_ms === 'number' && Number.isFinite(data.duration_ms) && data.duration_ms >= 0
        ? Math.round(data.duration_ms)
        : undefined;
      return {
        ...(requestId && { requestId }),
        text,
        ...(durationMs !== undefined && { durationMs }),
      };
    });
  };
}

const allowedVoices = new Set<TtsVoiceId>(['stella', 'tide']);
const allowedFormats = new Set<TtsAudioFormat>(['wav', 'pcm']);
const maxTtsChars = 10_000;
const maxTtsBodyBytes = 64 * 1024;
const maxTtsResponseBytes = 32 * 1024 * 1024;

async function readBinaryStream(response: Response, signal?: AbortSignal): Promise<Uint8Array> {
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        total += value.byteLength;
        if (total > maxTtsResponseBytes) {
          throw new ModelError('语音合成返回音频超出大小限制。', 'MODEL_PROTOCOL_INVALID');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function validateTtsOutput(audio: Uint8Array, format: TtsAudioFormat, contentType: string): void {
  const lowerCt = contentType.toLowerCase();
  if (lowerCt.includes('application/json') || lowerCt.startsWith('text/')) {
    throw new ModelError('DeepSeek 语音合成未返回有效音频数据。', 'MODEL_PROTOCOL_INVALID');
  }
  if (!audio.byteLength) {
    throw new ModelError('语音合成返回为空，请重试。', 'MODEL_EMPTY');
  }
  if (format === 'wav') {
    if (audio.byteLength < 44 || ascii(audio, 0, 4) !== 'RIFF' || ascii(audio, 8, 4) !== 'WAVE') {
      throw new ModelError('语音合成返回的 WAV 格式损坏或不受支持。', 'MODEL_PROTOCOL_INVALID');
    }
    const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
    const riffSize = view.getUint32(4, true);
    if (riffSize > 0 && riffSize < 0x7fffffff && audio.byteLength < riffSize + 8) {
      throw new ModelError('语音音频流中途断开，请重新朗读。', 'MODEL_NETWORK');
    }
    return;
  }
  if (audio.byteLength < 2 || audio.byteLength % 2 !== 0) {
    throw new ModelError('语音合成返回的 PCM 音频流不完整。', 'MODEL_NETWORK');
  }
}

/**
 * 独立语音合成服务（POST /v1/tools/tts）。
 * 仅合成用户指定的可见正文，不向 Agent 开放，支持取消与断流检测。
 */
export function createDeepSeekTts(options: { apiKey: string }): Handler<SpeechSynthesizeRequest, SpeechSynthesizeResponse> {
  const key = normalizeApiKey(options.apiKey);

  return async (request) => {
    const text = typeof request.text === 'string' ? request.text.trim() : '';
    if (!text) throw new ModelError('朗读文本不能为空。', 'MODEL_ERROR');
    if (text.length > maxTtsChars) {
      throw new ModelError(`单次朗读最多支持 ${maxTtsChars.toLocaleString()} 个字符，请缩短内容。`, 'MODEL_ERROR');
    }
    const voiceId: TtsVoiceId = request.voiceId ?? 'stella';
    if (!allowedVoices.has(voiceId)) {
      throw new ModelError('不支持的语音音色。', 'MODEL_ERROR');
    }
    const format: TtsAudioFormat = request.format ?? 'wav';
    if (!allowedFormats.has(format)) {
      throw new ModelError('不支持的音频输出格式，仅支持 wav 或 pcm。', 'MODEL_ERROR');
    }
    const filterMarkdown = request.filterMarkdown ?? true;
    const serialized = JSON.stringify({
      text,
      voice_id: voiceId,
      format,
      filter_markdown: filterMarkdown,
    });
    if (Buffer.byteLength(serialized, 'utf8') > maxTtsBodyBytes) {
      throw new ModelError('朗读请求正文超过 64 KiB 限制，请分段朗读。', 'MODEL_ERROR');
    }

    return deepSeekFetch({
      apiKey: key,
      path: '/v1/tools/tts',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: serialized,
      timeoutMs: 90_000,
      ...(request.signal ? { signal: request.signal } : {}),
    }, async (response) => {
      const audio = await readBinaryStream(response, request.signal);
      const contentType = response.headers.get('content-type') ?? '';
      validateTtsOutput(audio, format, contentType);
      return {
        audio,
        format,
        mimeType: format === 'wav' ? 'audio/wav' : 'audio/pcm',
      };
    });
  };
}
