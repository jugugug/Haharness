import type { Handler } from '@haharness/hacore';
import { object as isObject } from '../functions.js';
import { ModelError } from '../generate-text.js';
import type {
  ImageSearchHit,
  ImageSearchRequest,
  ImageSearchResponse,
  OcrPage,
  OcrPurpose,
  OcrRequest,
  OcrResponse,
  WebPage,
  WebRequest,
  WebResponse,
} from '../message.js';
import { deepSeekFetch, normalizeApiKey } from './transport.js';

function safePublicUrl(raw: unknown, maxLength = 2048): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLength) return '';
  const parsed = URL.parse(trimmed);
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || !parsed.host || parsed.username || parsed.password) {
    return '';
  }
  return parsed.href;
}

function cleanText(raw: unknown, maxLength: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function parseSearchSnippet(item: Record<string, unknown>): string | undefined {
  return cleanText(item.summary, 900) ?? cleanText(item.snippet, 400);
}

/**
 * 独立 DeepSeek 联网服务：
 * - kind === 'search' 调用 POST /v1/tools/search（type='text'）
 * - kind === 'read' 调用 POST /v1/tools/fetch
 * 不触发任何额外的 Chat Completions 推理调用，失败绝不自动改走另一条付费路径。
 */
export function createDeepSeekWeb(options: { apiKey: string }): Handler<WebRequest, WebResponse> {
  const key = normalizeApiKey(options.apiKey);

  return async ({ kind, text, signal }) => {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean) throw new ModelError(kind === 'search' ? '搜索关键词不能为空。' : '网页链接不能为空。', 'MODEL_ERROR');

    if (kind === 'search') {
      if (clean.length > 10_000) throw new ModelError('搜索关键词过长。', 'MODEL_ERROR');
      return deepSeekFetch({
        apiKey: key,
        path: '/v1/tools/search',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'text', query: clean, count: 6, need_content: false }),
        timeoutMs: 45_000,
        signal,
      }, async (response) => {
        const data: unknown = await response.json();
        if (!isObject(data) || !Array.isArray(data.results)) {
          throw new ModelError('DeepSeek 搜索服务响应格式异常。', 'MODEL_PROTOCOL_INVALID');
        }
        const pages = new Map<string, WebPage>();
        const lines: string[] = [];
        for (const item of data.results) {
          if (!isObject(item)) continue;
          const url = safePublicUrl(item.url);
          if (!url || pages.has(url)) continue;
          const title = cleanText(item.title, 160) ?? new URL(url).host;
          const snippet = parseSearchSnippet(item);
          const siteName = cleanText(item.site_name, 80);
          const publishedAt = cleanText(item.date ?? item.published_at, 40);
          pages.set(url, {
            url,
            title,
            ...(snippet && { snippet }),
            ...(siteName && { siteName }),
            ...(publishedAt && { publishedAt }),
          });
          lines.push(`[${pages.size}] ${title}${siteName ? `（${siteName}）` : ''}\n${snippet ?? '（无摘要）'}`);
        }
        const list = Array.from(pages.values());
        return {
          model: 'deepseek-search',
          mode: 'search',
          text: list.length ? lines.join('\n\n') : '未检索到匹配的公开网页结果。',
          pages: list,
        };
      });
    }

    const url = safePublicUrl(clean, 8192);
    if (!url) throw new ModelError('仅支持公开的 HTTP/HTTPS 网页链接。', 'MODEL_ERROR');

    return deepSeekFetch({
      apiKey: key,
      path: '/v1/tools/fetch',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
      timeoutMs: 45_000,
      signal,
    }, async (response) => {
      const data: unknown = await response.json();
      if (!isObject(data) || typeof data.content !== 'string') {
        throw new ModelError('DeepSeek 网页抓取服务响应格式异常。', 'MODEL_PROTOCOL_INVALID');
      }
      const content = data.content.trim();
      if (!content) {
        throw new ModelError('未能从该网页提取到可读正文。', 'MODEL_EMPTY');
      }
      const title = cleanText(data.title, 160) ?? new URL(url).host;
      return {
        model: 'deepseek-fetch',
        mode: 'fetch',
        text: content,
        pages: [{ url, title }],
      };
    });
  };
}

const dataUrlImageRegex = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+=*)$/;

/**
 * 独立图片搜索服务（POST /v1/tools/search，支持 text_to_image 与 image_to_image）。
 * 仅返回结构化公开来源元数据，不自动下载或加载第三方图片资源。
 */
export function createDeepSeekImageSearch(options: { apiKey: string }): Handler<ImageSearchRequest, ImageSearchResponse> {
  const key = normalizeApiKey(options.apiKey);

  return async (request) => {
    const count = request.count !== undefined
      ? Math.max(1, Math.min(20, Math.trunc(request.count)))
      : 6;
    let body: Record<string, unknown>;

    if (request.kind === 'text_to_image') {
      const query = typeof request.query === 'string' ? request.query.trim() : '';
      if (!query || query.length > 10_000) {
        throw new ModelError('以文搜图需要非空公开关键词。', 'MODEL_ERROR');
      }
      body = { type: 'text_to_image', query, count, need_content: false };
    } else {
      const match = typeof request.imageDataUrl === 'string' ? dataUrlImageRegex.exec(request.imageDataUrl.trim()) : null;
      if (!match) {
        throw new ModelError('以图搜图仅支持本地已选定的 PNG、JPEG、WebP 或 GIF 图片。', 'MODEL_ERROR');
      }
      const base64 = match[2]!;
      const approxBytes = Math.floor((base64.length * 3) / 4);
      if (approxBytes > 32 * 1024 * 1024) {
        throw new ModelError('图片超过 32 MiB 限制，无法进行以图搜图。', 'MODEL_ERROR');
      }
      const imagePayload: Record<string, unknown> = { base64 };
      if (request.region) {
        const { xMin, yMin, xMax, yMax } = request.region;
        if (![xMin, yMin, xMax, yMax].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1) ||
            xMax <= xMin || yMax <= yMin) {
          throw new ModelError('图片裁剪区域参数无效。', 'MODEL_ERROR');
        }
        imagePayload.region = { x_min: xMin, y_min: yMin, x_max: xMax, y_max: yMax };
      }
      const query = typeof request.query === 'string' && request.query.trim()
        ? request.query.trim().slice(0, 1000)
        : undefined;
      body = {
        type: 'image_to_image',
        image: imagePayload,
        ...(query && { query }),
        count,
      };
    }

    return deepSeekFetch({
      apiKey: key,
      path: '/v1/tools/search',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeoutMs: 45_000,
      ...(request.signal ? { signal: request.signal } : {}),
    }, async (response) => {
      const data: unknown = await response.json();
      if (!isObject(data) || !Array.isArray(data.results)) {
        throw new ModelError('DeepSeek 图片搜索响应格式异常。', 'MODEL_PROTOCOL_INVALID');
      }
      const results: ImageSearchHit[] = [];
      const seen = new Set<string>();
      for (const item of data.results) {
        if (!isObject(item)) continue;
        const pageUrl = safePublicUrl(item.url);
        if (!pageUrl) continue;
        const imageObj = isObject(item.image) ? item.image : undefined;
        const imageUrl = imageObj ? safePublicUrl(imageObj.url) : '';
        const dedupeKey = pageUrl + '\0' + imageUrl;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        const title = cleanText(item.title, 160) ?? new URL(pageUrl).host;
        const siteName = cleanText(item.site_name, 80);
        const publishedAt = cleanText(item.published_at ?? item.date, 40);
        const snippet = cleanText(item.snippet, 300);
        const alt = imageObj ? cleanText(imageObj.alt, 200) : undefined;
        const width = imageObj ? positiveInt(imageObj.width) : undefined;
        const height = imageObj ? positiveInt(imageObj.height) : undefined;
        results.push({
          title,
          pageUrl,
          ...(siteName && { siteName }),
          ...(publishedAt && { publishedAt }),
          ...(snippet && { snippet }),
          ...(imageUrl && { imageUrl }),
          ...(alt && { alt }),
          ...(width !== undefined && { width }),
          ...(height !== undefined && { height }),
        });
      }
      return { kind: request.kind, results };
    });
  };
}

const allowedOcrPurposes = new Set<OcrPurpose>(['text_recognition', 'rich_layout_recognition']);
const maxOcrBytes = 100 * 1024 * 1024;

/**
 * 独立 OCR 文字识别服务（POST /v1/tools/ocr，multipart/form-data 严格仅传 file 与 purpose 两项字段）。
 */
export function createDeepSeekOcr(options: { apiKey: string }): Handler<OcrRequest, OcrResponse> {
  const key = normalizeApiKey(options.apiKey);

  return async (request) => {
    const fileName = typeof request.fileName === 'string'
      ? request.fileName.replace(/[/\\:\0]/g, '_').trim().slice(0, 160)
      : '';
    if (!fileName) throw new ModelError('OCR 文件名无效。', 'MODEL_ERROR');
    if (!(request.bytes instanceof Uint8Array) || !request.bytes.byteLength || request.bytes.byteLength > maxOcrBytes) {
      throw new ModelError('OCR 文件为空或超过 100 MiB 限制。', 'MODEL_ERROR');
    }
    const purpose: OcrPurpose = request.purpose ?? 'text_recognition';
    if (!allowedOcrPurposes.has(purpose)) {
      throw new ModelError('不支持的 OCR 识别模式。', 'MODEL_ERROR');
    }

    const form = new FormData();
    const copy = new Uint8Array(request.bytes.byteLength);
    copy.set(request.bytes);
    form.append('file', new Blob([copy], { type: request.mimeType || 'application/octet-stream' }), fileName);
    form.append('purpose', purpose);

    return deepSeekFetch({
      apiKey: key,
      path: '/v1/tools/ocr',
      method: 'POST',
      body: form,
      timeoutMs: 90_000,
      ...(request.signal ? { signal: request.signal } : {}),
    }, async (response) => {
      const data: unknown = await response.json();
      if (!isObject(data) || !Array.isArray(data.pages)) {
        throw new ModelError('DeepSeek OCR 响应格式异常。', 'MODEL_PROTOCOL_INVALID');
      }
      const pages: OcrPage[] = [];
      for (const item of data.pages) {
        if (!isObject(item) || typeof item.index !== 'number' || !Number.isSafeInteger(item.index) ||
            item.index < 0 || typeof item.text !== 'string') {
          throw new ModelError('DeepSeek OCR 返回的页面内容不完整。', 'MODEL_PROTOCOL_INVALID');
        }
        const finishReason = typeof item.finish_reason === 'string' && item.finish_reason.trim()
          ? item.finish_reason.trim().toLowerCase()
          : undefined;
        pages.push({
          index: item.index,
          text: item.text,
          ...(finishReason && { finishReason }),
        });
      }
      if (!pages.length) {
        throw new ModelError('DeepSeek OCR 未返回任何页面内容。', 'MODEL_EMPTY');
      }
      pages.sort((a, b) => a.index - b.index);
      const usage = isObject(data.usage) ? data.usage : undefined;
      const inputTokens = usage ? positiveInt(usage.input_tokens) : undefined;
      const outputTokens = usage ? positiveInt(usage.output_tokens) : undefined;
      const id = typeof data.id === 'string' && data.id.trim() ? data.id.trim() : undefined;
      const echoedPurpose = typeof data.purpose === 'string' && allowedOcrPurposes.has(data.purpose as OcrPurpose)
        ? (data.purpose as OcrPurpose)
        : purpose;
      return {
        ...(id && { id }),
        purpose: echoedPurpose,
        pageCount: typeof data.page_count === 'number' && Number.isSafeInteger(data.page_count) && data.page_count >= 0
          ? data.page_count
          : pages.length,
        pages,
        ...(inputTokens !== undefined && { inputTokens }),
        ...(outputTokens !== undefined && { outputTokens }),
      };
    });
  };
}
