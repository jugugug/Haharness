import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHacore } from '@haharness/hacore';
import {
  createDeepSeekImageSearch,
  createDeepSeekOcr,
  createDeepSeekWeb,
  lookupWeb,
  ModelError,
  recognizeOcr,
  searchImages,
} from '@haharness/model';

const options = { apiKey: 'sk-test-stage4' };
const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const tinyPngDataUrl = `data:image/png;base64,${tinyPngBase64}`;

test('createDeepSeekWeb: 独立调用 Search 与 Fetch，支持空结果、非法网址拦截、错误映射与取消且不回退推理', async (t) => {
  const core = createHacore();
  core.register(lookupWeb, createDeepSeekWeb(options));

  const requests: { url: string; body: Record<string, unknown> }[] = [];
  let mode: 'ok' | 'empty' | 'http429' | 'http401' | 'http402' | 'emptyFetch' | 'abort' = 'ok';

  const mockFetch = t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    const target = String(url);
    assert.ok(!target.includes('/chat/completions'), '独立联网不得调用 chat/completions');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    requests.push({ url: target, body });

    if (mode === 'abort') {
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')));
      });
    }
    if (mode === 'http401') return new Response('', { status: 401 });
    if (mode === 'http402') return new Response('', { status: 402 });
    if (mode === 'http429') return new Response('', { status: 429 });

    if (target.endsWith('/v1/tools/search')) {
      if (mode === 'empty') return Response.json({ results: [] });
      return Response.json({
        results: [
          {
            title: 'Hacore 设计说明',
            url: 'https://example.org/hacore',
            snippet: '轻量组件边界',
            site_name: 'Example Docs',
            date: '2026-12-20',
          },
          {
            title: '重复链接会被去重',
            url: 'https://example.org/hacore',
            snippet: 'duplicate',
          },
          {
            title: '含凭据链接会被过滤',
            url: 'https://user:pass@example.org/secret',
            snippet: 'blocked',
          },
        ],
      });
    }

    if (target.endsWith('/v1/tools/fetch')) {
      if (mode === 'emptyFetch') return Response.json({ title: '空白页', content: '   ' });
      return Response.json({ title: 'Hacore 正文', content: '# Hacore\n\n核心架构全文。' });
    }
    throw new Error('unexpected url: ' + target);
  });

  const ac = new AbortController();
  const searched = await core.run(lookupWeb, { kind: 'search', text: 'Hacore 架构', signal: ac.signal });
  assert.equal(searched.mode, 'search');
  assert.equal(searched.pages.length, 1);
  assert.equal(searched.pages[0]?.url, 'https://example.org/hacore');
  assert.equal(searched.pages[0]?.siteName, 'Example Docs');
  assert.equal(searched.pages[0]?.publishedAt, '2026-12-20');
  assert.equal(requests[0]?.body.type, 'text');
  assert.equal(requests[0]?.body.need_content, false);

  mode = 'empty';
  const emptyRes = await core.run(lookupWeb, { kind: 'search', text: '冷门无结果关键词', signal: ac.signal });
  assert.equal(emptyRes.mode, 'search');
  assert.deepEqual(emptyRes.pages, []);
  assert.match(emptyRes.text, /未检索到/);

  mode = 'ok';
  const fetched = await core.run(lookupWeb, { kind: 'read', text: 'https://example.org/hacore', signal: ac.signal });
  assert.equal(fetched.mode, 'fetch');
  assert.equal(fetched.text, '# Hacore\n\n核心架构全文。');
  assert.deepEqual(fetched.pages, [{ url: 'https://example.org/hacore', title: 'Hacore 正文' }]);

  // 非法网址本地拦截，不发网络请求
  const beforeInvalid = mockFetch.mock.callCount();
  await assert.rejects(core.run(lookupWeb, { kind: 'read', text: 'ftp://example.org/file', signal: ac.signal }), ModelError);
  await assert.rejects(core.run(lookupWeb, { kind: 'read', text: 'https://u:p@example.org/', signal: ac.signal }), ModelError);
  assert.equal(mockFetch.mock.callCount(), beforeInvalid);

  // 错误状态不自动重发/不回退另一路径
  mode = 'http401';
  const before401 = mockFetch.mock.callCount();
  await assert.rejects(core.run(lookupWeb, { kind: 'search', text: 'a', signal: ac.signal }), (e: unknown) =>
    e instanceof ModelError && e.code === 'MODEL_AUTH');
  assert.equal(mockFetch.mock.callCount(), before401 + 1);

  mode = 'http402';
  await assert.rejects(core.run(lookupWeb, { kind: 'search', text: 'a', signal: ac.signal }), (e: unknown) =>
    e instanceof ModelError && e.code === 'MODEL_BALANCE');

  mode = 'http429';
  await assert.rejects(core.run(lookupWeb, { kind: 'read', text: 'https://example.org/a', signal: ac.signal }), (e: unknown) =>
    e instanceof ModelError && e.code === 'MODEL_RATE_LIMIT');

  mode = 'emptyFetch';
  await assert.rejects(core.run(lookupWeb, { kind: 'read', text: 'https://example.org/empty', signal: ac.signal }), (e: unknown) =>
    e instanceof ModelError && e.code === 'MODEL_EMPTY');

  // 取消中断
  mode = 'abort';
  const cancelAc = new AbortController();
  const pending = core.run(lookupWeb, { kind: 'search', text: 'slow', signal: cancelAc.signal });
  setTimeout(() => cancelAc.abort(), 15);
  await assert.rejects(pending, (e: unknown) => e instanceof ModelError && e.message.includes('已停止生成'));
});

test('createDeepSeekImageSearch: 支持以文搜图与以图搜图（剥离 data 前缀、校验区域），仅返回公开元数据', async (t) => {
  const core = createHacore();
  core.register(searchImages, createDeepSeekImageSearch(options));

  const bodies: Record<string, unknown>[] = [];
  const mockFetch = t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    assert.equal(String(url), 'https://api.deepseek.com/v1/tools/search');
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return Response.json({
      results: [
        {
          title: '蓝底白字示意图',
          url: 'https://gallery.example.org/item/1',
          site_name: 'Example Gallery',
          published_at: '2026-11-02',
          snippet: '示例图卡说明',
          image: {
            url: 'https://cdn.example.org/item1.png',
            alt: '蓝色卡片',
            width: 800,
            height: 600,
          },
        },
      ],
    });
  });

  const textRes = await core.run(searchImages, { kind: 'text_to_image', query: '蓝底卡片设计', count: 4 });
  assert.equal(textRes.kind, 'text_to_image');
  assert.equal(bodies[0]?.type, 'text_to_image');
  assert.equal(bodies[0]?.query, '蓝底卡片设计');
  assert.equal(bodies[0]?.count, 4);
  assert.equal(textRes.results.length, 1);
  assert.equal(textRes.results[0]?.pageUrl, 'https://gallery.example.org/item/1');
  assert.equal(textRes.results[0]?.width, 800);
  assert.equal(textRes.results[0]?.height, 600);
  assert.equal(textRes.results[0]?.alt, '蓝色卡片');

  const imgRes = await core.run(searchImages, {
    kind: 'image_to_image',
    imageDataUrl: tinyPngDataUrl,
    query: '原图出处',
    region: { xMin: 0.1, yMin: 0.2, xMax: 0.9, yMax: 0.8 },
  });
  assert.equal(imgRes.kind, 'image_to_image');
  assert.equal(bodies[1]?.type, 'image_to_image');
  assert.equal(bodies[1]?.query, '原图出处');
  const sentImage = bodies[1]?.image as Record<string, unknown>;
  assert.equal(sentImage.base64, tinyPngBase64);
  assert.ok(!String(sentImage.base64).startsWith('data:'), 'base64 字段不得携带 data: 前缀');
  assert.deepEqual(sentImage.region, { x_min: 0.1, y_min: 0.2, x_max: 0.9, y_max: 0.8 });

  // 非法输入不触发外发
  const countBefore = mockFetch.mock.callCount();
  await assert.rejects(core.run(searchImages, { kind: 'image_to_image', imageDataUrl: 'not-a-data-url' }), ModelError);
  await assert.rejects(core.run(searchImages, {
    kind: 'image_to_image',
    imageDataUrl: tinyPngDataUrl,
    region: { xMin: 0.8, yMin: 0, xMax: 0.2, yMax: 1 },
  }), ModelError);
  assert.equal(mockFetch.mock.callCount(), countBefore);
});

test('createDeepSeekOcr: multipart 严格仅含 file 与 purpose 两字段，按 index 排序并校验响应', async (t) => {
  const core = createHacore();
  core.register(recognizeOcr, createDeepSeekOcr(options));

  let capturedKeys: string[] = [];
  let capturedPurpose = '';
  let capturedFileName = '';
  let capturedBytes = new Uint8Array();
  let badResponse = false;

  const mockFetch = t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    assert.equal(String(url), 'https://api.deepseek.com/v1/tools/ocr');
    assert.ok(init.body instanceof FormData, 'OCR 必须使用 FormData');
    capturedKeys = Array.from(init.body.keys());
    capturedPurpose = String(init.body.get('purpose'));
    const file = init.body.get('file') as File;
    capturedFileName = file.name;
    capturedBytes = new Uint8Array(await file.arrayBuffer());
    if (badResponse) return Response.json({ invalid: true });
    return Response.json({
      id: 'ocr-123',
      object: 'ocr.result',
      purpose: capturedPurpose,
      page_count: 2,
      pages: [
        { index: 1, text: '第二页内容', finish_reason: 'stop' },
        { index: 0, text: '第一页内容', finish_reason: 'stop' },
      ],
      usage: { input_tokens: 420, output_tokens: 85 },
    });
  });

  const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const res = await core.run(recognizeOcr, {
    fileName: 'scan-p1.png',
    mimeType: 'image/png',
    bytes: payload,
    purpose: 'rich_layout_recognition',
  });
  assert.deepEqual(capturedKeys.sort(), ['file', 'purpose']);
  assert.equal(capturedPurpose, 'rich_layout_recognition');
  assert.equal(capturedFileName, 'scan-p1.png');
  assert.deepEqual(capturedBytes, payload);
  assert.equal(res.id, 'ocr-123');
  assert.equal(res.pageCount, 2);
  assert.deepEqual(res.pages.map((p) => p.text), ['第一页内容', '第二页内容']);
  assert.equal(res.inputTokens, 420);
  assert.equal(res.outputTokens, 85);

  badResponse = true;
  await assert.rejects(core.run(recognizeOcr, {
    fileName: 'scan.png',
    mimeType: 'image/png',
    bytes: payload,
  }), (e: unknown) => e instanceof ModelError && e.code === 'MODEL_PROTOCOL_INVALID');

  const countBefore = mockFetch.mock.callCount();
  await assert.rejects(core.run(recognizeOcr, {
    fileName: 'empty.png',
    mimeType: 'image/png',
    bytes: new Uint8Array(),
  }), ModelError);
  assert.equal(mockFetch.mock.callCount(), countBefore);
});

test('createDeepSeekOcr: 拒绝空 pages 列表，忠实保留 finish_reason=length 与 pageCount 缺页信息', async (t) => {
  const core = createHacore();
  core.register(recognizeOcr, createDeepSeekOcr(options));
  const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let mode: 'emptyPages' | 'truncated' | 'missingPage' = 'emptyPages';

  t.mock.method(globalThis, 'fetch', async () => {
    if (mode === 'emptyPages') return Response.json({ id: 'o0', purpose: 'text_recognition', page_count: 0, pages: [] });
    if (mode === 'truncated') {
      return Response.json({
        id: 'o1',
        purpose: 'text_recognition',
        page_count: 1,
        pages: [{ index: 0, text: '截断片段...', finish_reason: 'LENGTH' }],
      });
    }
    return Response.json({
      id: 'o2',
      purpose: 'text_recognition',
      page_count: 2,
      pages: [{ index: 0, text: '仅第一页', finish_reason: 'stop' }],
    });
  });

  await assert.rejects(
    core.run(recognizeOcr, { fileName: 'a.png', mimeType: 'image/png', bytes: payload }),
    (e: unknown) => e instanceof ModelError && e.code === 'MODEL_EMPTY',
  );

  mode = 'truncated';
  const trunc = await core.run(recognizeOcr, { fileName: 'b.png', mimeType: 'image/png', bytes: payload });
  assert.equal(trunc.pages[0]?.finishReason, 'length');

  mode = 'missingPage';
  const missing = await core.run(recognizeOcr, { fileName: 'c.png', mimeType: 'image/png', bytes: payload });
  assert.equal(missing.pageCount, 2);
  assert.equal(missing.pages.length, 1);
});
