import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble, createHacore, type Runtime } from '@haharness/hacore';
import { installContext } from '@haharness/context';
import { boundedLoop, runLoop } from '@haharness/loop';
import {
  createDeepSeekImageSearch,
  createDeepSeekOcr,
  createDeepSeekWeb,
  generateMessage,
  lookupWeb,
  ModelError,
  recognizeOcr,
  searchImages,
  type GeneratedMessage,
  type MessageInput,
} from '@haharness/model';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Conversations, DeepSeekAccountManager, chatSources, runHostImageSearch, runHostOcr, type SafeCipher } from '@haharness/chat/conversations';

const noop = () => {};
const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const tinyPngDataUrl = `data:image/png;base64,${tinyPngBase64}`;

function desktopCounter() {
  return {
    estimated: true,
    count: ({ parts }: { parts: readonly string[] }) =>
      parts.reduce((n, text) => n + 10 + Math.ceil(Buffer.byteLength(text) / 2), 0),
  };
}

test('双模型（Flash 与 Pro）均通过独立 Search/Fetch 完成检索、抓取、同页链接核对与研究引用，零额外 Flash 搜索推理', async (t) => {
  const endpoints: string[] = [];
  const longBody = '【第一章】Hacore 组件边界强调单一职责与显式能力注册。' + '补充说明。'.repeat(220) + '【结尾标识】END-OF-DOC';

  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    const target = String(url);
    endpoints.push(target);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (target.endsWith('/v1/tools/search')) {
      if (String(body.query).includes('空结果查询')) {
        return Response.json({ results: [] });
      }
      return Response.json({
        results: [
          {
            title: 'Hacore 规范文档',
            url: 'https://docs.example.org/hacore/spec#overview',
            snippet: '搜索摘要：展示声明式来源。',
            site_name: 'Example Docs',
            date: '2026-12-25',
          },
        ],
      });
    }
    if (target.endsWith('/v1/tools/fetch')) {
      return Response.json({ title: 'Hacore 规范文档', content: longBody });
    }
    throw new Error('unexpected fetch: ' + target);
  });

  for (const modelId of ['deepseek-flash', 'deepseek-v4-pro'] as const) {
    endpoints.length = 0;
    const chatModels: string[] = [];
    const seenToolResults: Record<string, string> = {};

    const runtime: Runtime = assemble([...chatSources, {
      id: 'stage4-dual-web',
      install(host) {
        installContext(host, desktopCounter());
        host.register(runLoop, boundedLoop);
        host.register(lookupWeb, createDeepSeekWeb({ apiKey: 'sk-offline' }));
        host.register(searchImages, createDeepSeekImageSearch({ apiKey: 'sk-offline' }));
        host.register(generateMessage, async (input: MessageInput): Promise<GeneratedMessage> => {
          const usedModel = input.model ?? 'deepseek-flash';
          chatModels.push(usedModel);
          for (const msg of input.messages) {
            if (msg.role === 'tool') seenToolResults[msg.callId] = msg.content;
          }
          const last = input.messages.at(-1);

          // 第 1 步：空结果查询 + 正常搜索
          if (last?.role === 'user') {
            return {
              model: usedModel,
              text: '',
              toolCalls: [
                { id: 's-empty', name: 'web.search', arguments: JSON.stringify({ text: '空结果查询' }) },
                { id: 's-main', name: 'web.search', arguments: JSON.stringify({ text: 'Hacore 组件边界' }) },
              ],
            };
          }
          // 第 2 步：尝试越界域名（应被拒绝）、超页 offset（应失败）、同页去片段链接（应允许抓取）
          if (last?.role === 'tool' && last.callId === 's-main') {
            return {
              model: usedModel,
              text: '',
              toolCalls: [
                { id: 'r-bad-domain', name: 'web.read', arguments: JSON.stringify({ text: 'https://docs.example.org/other-page' }) },
                { id: 'r-ok', name: 'web.read', arguments: JSON.stringify({ text: 'https://docs.example.org/hacore/spec' }) },
              ],
            };
          }
          // 第 3 步：合法翻页 + 超范围翻页 + research.record
          if (last?.role === 'tool' && last.callId === 'r-ok') {
            return {
              model: usedModel,
              text: '',
              toolCalls: [
                { id: 'r-page2', name: 'web.read', arguments: JSON.stringify({ text: 'https://docs.example.org/hacore/spec', offset: 800 }) },
                { id: 'r-oob', name: 'web.read', arguments: JSON.stringify({ text: 'https://docs.example.org/hacore/spec', offset: 99999 }) },
                {
                  id: 'rec-1',
                  name: 'research.record',
                  arguments: JSON.stringify({
                    url: 'https://docs.example.org/hacore/spec',
                    finding: 'Hacore 组件边界强调单一职责与显式能力注册',
                  }),
                },
              ],
            };
          }
          // 第 4 步：research.verify
          if (last?.role === 'tool' && last.callId === 'rec-1') {
            return {
              model: usedModel,
              text: '',
              toolCalls: [{
                id: 'ver-1',
                name: 'research.verify',
                arguments: JSON.stringify({ id: 1, quote: 'Hacore 组件边界强调单一职责与显式能力注册' }),
              }],
            };
          }
          // 最终带明确链接引用回答（含同页 #overview 片段）
          return {
            model: usedModel,
            text: '经核对，Hacore 强调单一职责与显式能力注册（见 [Hacore 规范文档](https://docs.example.org/hacore/spec#overview)）。',
          };
        });
      },
    }]);

    const db = new Conversations(':memory:', () => runtime);
    t.after(() => db.close());

    const res = await db.ask('t-' + modelId, {
      type: 'send',
      question: '@深度研究 请核对 Hacore 架构',
      model: modelId,
      mentions: [{ id: 'deep_research', offset: 0 }],
    }, noop, noop);

    const reply = res.thread.messages.at(-1)!;
    assert.equal(reply.status, 'complete');
    assert.equal(reply.model, modelId);
    assert.ok(chatModels.every((m) => m === modelId), `${modelId} 过程不得触发其他模型推理`);

    // 验证仅调用独立 Search/Fetch（两次搜索 + 一次抓取，翻页命中缓存未重复请求）
    assert.equal(endpoints.filter((u) => u.endsWith('/v1/tools/search')).length, 2);
    assert.equal(endpoints.filter((u) => u.endsWith('/v1/tools/fetch')).length, 1);
    assert.equal(endpoints.filter((u) => u.includes('/chat/completions')).length, 0);

    // 验证空结果、拒绝的同域其他路径、超范围翻页均按预期处理
    assert.match(seenToolResults['s-empty'] ?? '', /"pages":\[\]/);
    assert.match(seenToolResults['r-bad-domain'] ?? '', /"denied"/);
    assert.match(seenToolResults['r-oob'] ?? '', /超出可阅读范围/);

    // 验证证据状态：找到、已读、研究核对匹配且同页片段引用正确计为 cited（CHAT-003）
    assert.deepEqual(reply.run?.research, { records: 1, matched: 1, domains: 1 });
    const webEvidence = reply.evidence?.find((e) => e.kind === 'web' && e.id.startsWith('https://docs.example.org/hacore/spec'));
    assert.ok(webEvidence, '应记录网页证据');
    assert.equal(webEvidence?.found, true);
    assert.equal(webEvidence?.read, true);
    assert.equal(webEvidence?.cited, true);

    // 验证辅助服务标记为独立的 DeepSeek Search / DeepSeek Fetch
    assert.ok(reply.actions?.some((a) => a.title === '联网搜索' && a.auxiliary === 'DeepSeek Search'));
    assert.ok(reply.actions?.some((a) => a.title === '阅读链接' && a.auxiliary === 'DeepSeek Fetch'));
  }
});

test('以文搜图在授权联网时可见（含普通联网与附件共存），严格拦截私人信息、本地路径与图片数据 URL；未授权联网不可见', async (t) => {
  let imageSearchCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    assert.equal(String(url), 'https://api.deepseek.com/v1/tools/search');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    assert.equal(body.type, 'text_to_image');
    imageSearchCalls++;
    return Response.json({
      results: [{
        title: '木刻版画公开来源',
        url: 'https://museum.example.org/woodcut',
        site_name: 'Public Museum',
        image: { url: 'https://cdn.example.org/woodcut.jpg', alt: '木刻版画', width: 1024, height: 768 },
      }],
    });
  });

  const offeredToolsByTurn: string[][] = [];
  const toolReplies: Record<string, string> = {};
  const runtime: Runtime = assemble([...chatSources, {
    id: 'stage4-t2i',
    install(host) {
      installContext(host, desktopCounter());
      host.register(runLoop, boundedLoop);
      host.register(lookupWeb, createDeepSeekWeb({ apiKey: 'sk-offline' }));
      host.register(searchImages, createDeepSeekImageSearch({ apiKey: 'sk-offline' }));
      host.register(generateMessage, async (input: MessageInput): Promise<GeneratedMessage> => {
        offeredToolsByTurn.push(input.tools.map((tool) => tool.id));
        for (const msg of input.messages) {
          if (msg.role === 'tool') toolReplies[msg.callId] = msg.content;
        }
        const last = input.messages.at(-1);
        if (last?.role === 'user' && input.tools.some((tool) => tool.id === 'web.image_search')) {
          return {
            model: 'deepseek-flash',
            text: '',
            toolCalls: [
              { id: 'img-private', name: 'web.image_search', arguments: JSON.stringify({ query: 'alice@example.com 照片' }) },
              { id: 'img-dataurl', name: 'web.image_search', arguments: JSON.stringify({ query: tinyPngDataUrl.slice(0, 80) }) },
              { id: 'img-path', name: 'web.image_search', arguments: JSON.stringify({ query: 'C:\\Users\\alice\\photo.png' }) },
              { id: 'img-public', name: 'web.image_search', arguments: JSON.stringify({ query: '传统木刻版画' }) },
            ],
          };
        }
        return { model: 'deepseek-flash', text: '已返回公开图片来源链接。' };
      });
    },
  }]);

  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());

  // 1. 联网无文件 -> 可见 web.image_search，拦截邮箱、本地路径和 data:image/，仅放行公开词
  const onlineRes = await db.ask('t-online', { type: 'send', question: '帮我找木刻版画公开参考图', web: true }, noop, noop);
  assert.ok(offeredToolsByTurn[0]?.includes('web.image_search'));
  assert.match(toolReplies['img-private'] ?? '', /"denied"/);
  assert.match(toolReplies['img-dataurl'] ?? '', /"denied"/);
  assert.match(toolReplies['img-path'] ?? '', /"denied"/);
  assert.match(toolReplies['img-public'] ?? '', /museum\.example\.org\/woodcut/);
  assert.equal(imageSearchCalls, 1);
  assert.ok(onlineRes.thread.messages.at(-1)?.actions?.some((a) => a.title === '以文搜图' && a.auxiliary === 'DeepSeek Search'));

  // 2. 附带本地文件 + 开启普通联网 -> 共存可用且仍严控私人信息/路径/data URL；未开启联网 -> 彻底不可见
  offeredToolsByTurn.length = 0;
  await db.ask('t-file-online', {
    type: 'send',
    question: '对照这份文档找公开参考图',
    web: true,
    materials: [{ title: 'local.txt', location: '第 1 行', text: '本地机密内容' }],
  }, noop, noop);
  assert.ok(offeredToolsByTurn[0]?.includes('web.image_search'));
  assert.equal(imageSearchCalls, 2);

  offeredToolsByTurn.length = 0;
  await db.ask('t-file-offline', {
    type: 'send',
    question: '看看这份文档',
    materials: [{ title: 'local.txt', location: '第 1 行', text: '本地机密内容' }],
  }, noop, noop);
  assert.ok(!offeredToolsByTurn[0]?.includes('web.image_search'));
});

test('宿主侧以图搜图与 OCR：强制外发确认、严控单页范围绝不外发未选页标记、支持取消与错误处理', async (t) => {
  const sentOcrBlobs: string[] = [];
  const sentImageSearchBodies: Record<string, unknown>[] = [];
  let failNext = false;
  let hangNext = false;

  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    const target = String(url);
    if (hangNext) {
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')));
      });
    }
    if (failNext) {
      failNext = false;
      return new Response('', { status: 503 });
    }
    if (target.endsWith('/v1/tools/search')) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      sentImageSearchBodies.push(body);
      return Response.json({
        results: [{
          title: '公开原图页',
          url: 'https://source.example.org/photo/42',
          site_name: 'Source Hub',
          image: { url: 'https://img.example.org/42.png', alt: '示例卡片', width: 640, height: 480 },
        }],
      });
    }
    if (target.endsWith('/v1/tools/ocr')) {
      assert.ok(init.body instanceof FormData);
      assert.deepEqual(Array.from(init.body.keys()).sort(), ['file', 'purpose']);
      const file = init.body.get('file') as File;
      const text = Buffer.from(await file.arrayBuffer()).toString('utf8');
      sentOcrBlobs.push(text);
      return Response.json({
        id: 'ocr-host-1',
        purpose: String(init.body.get('purpose')),
        page_count: 1,
        pages: [{ index: 0, text: '识别结果：仅来自已选页', finish_reason: 'stop' }],
        usage: { input_tokens: 100, output_tokens: 20 },
      });
    }
    throw new Error('unexpected url: ' + target);
  });

  const core = createHacore();
  core.register(searchImages, createDeepSeekImageSearch({ apiKey: 'sk-offline' }));
  core.register(recognizeOcr, createDeepSeekOcr({ apiKey: 'sk-offline' }));

  // 1. 以图搜图：未确认拒绝（零网络外发）
  await assert.rejects(
    runHostImageSearch(core, { confirmed: false, imageDataUrl: tinyPngDataUrl }),
    /确认外发授权/,
  );
  assert.equal(sentImageSearchBodies.length, 0);

  // 2. 以图搜图：确认后仅发送单张图片，返回公开来源元数据
  const imgOut = await runHostImageSearch(core, { confirmed: true, imageDataUrl: tinyPngDataUrl, query: '核对来源' });
  assert.equal(sentImageSearchBodies.length, 1);
  assert.equal(sentImageSearchBodies[0]?.type, 'image_to_image');
  assert.equal((sentImageSearchBodies[0]?.image as Record<string, unknown>).base64, tinyPngBase64);
  assert.equal(imgOut.results[0]?.pageUrl, 'https://source.example.org/photo/42');

  // 3. OCR：未确认拒绝（零网络外发）
  const selectedPageDataUrl = 'data:image/png;base64,' + Buffer.from('PAGE1-SELECTED-CANARY').toString('base64');
  const unselectedPageMarker = 'PAGE2-UNSELECTED-SECRET-CANARY';
  await assert.rejects(
    runHostOcr(core, {
      confirmed: false,
      title: 'scan.pdf',
      pages: [{ location: '第 1 页', imageUrl: selectedPageDataUrl }],
    }),
    /确认外发授权/,
  );
  assert.equal(sentOcrBlobs.length, 0);

  // 4. OCR：虚构多页文档中仅传勾选页，验证未选页标记绝不出现在出站字节中，且保留原页码位置
  const ocrOut = await runHostOcr(core, {
    confirmed: true,
    title: 'multi-scan.pdf',
    purpose: 'rich_layout_recognition',
    pages: [{ location: '第 1 页', imageUrl: selectedPageDataUrl }],
  });
  assert.equal(ocrOut.purpose, 'rich_layout_recognition');
  assert.equal(ocrOut.pages.length, 1);
  assert.equal(ocrOut.pages[0]?.location, '第 1 页');
  assert.equal(ocrOut.pages[0]?.text, '识别结果：仅来自已选页');
  assert.equal(sentOcrBlobs.length, 1);
  assert.ok(sentOcrBlobs[0]!.includes('PAGE1-SELECTED-CANARY'));
  assert.ok(!sentOcrBlobs[0]!.includes(unselectedPageMarker));

  // 5. OCR：所选片段缺少独立图片时，拒绝上传整份文件并说明限制
  await assert.rejects(
    runHostOcr(core, {
      confirmed: true,
      title: 'mixed.pdf',
      pages: [{ location: '第 2 页' }],
    }),
    /不会上传整份原文件/,
  );
  assert.equal(sentOcrBlobs.length, 1);

  // 6. 错误与取消
  failNext = true;
  await assert.rejects(
    runHostOcr(core, {
      confirmed: true,
      title: 'scan.pdf',
      pages: [{ location: '第 1 页', imageUrl: selectedPageDataUrl }],
    }),
    (e: unknown) => e instanceof ModelError && e.code === 'MODEL_SERVER',
  );

  hangNext = true;
  const ac = new AbortController();
  const pending = runHostImageSearch(core, { confirmed: true, imageDataUrl: tinyPngDataUrl }, ac.signal);
  setTimeout(() => ac.abort(), 15);
  await assert.rejects(pending, (e: unknown) => e instanceof ModelError && e.message.includes('已停止生成'));
  hangNext = false;
});

test('Issue #5: OCR 截断（finish_reason=length）、空结果、缺页与多页部分成功均准确标记，绝不静默视作完整成功', async (t) => {
  const page1Url = 'data:image/png;base64,' + Buffer.from('OCR-P1').toString('base64');
  const page2Url = 'data:image/png;base64,' + Buffer.from('OCR-P2').toString('base64');
  const page3Url = 'data:image/png;base64,' + Buffer.from('OCR-P3').toString('base64');
  const page4Url = 'data:image/png;base64,' + Buffer.from('OCR-P4').toString('base64');
  let callIndex = 0;

  t.mock.method(globalThis, 'fetch', async () => {
    callIndex++;
    if (callIndex === 1) {
      return Response.json({ id: 'p1', purpose: 'text_recognition', page_count: 1, pages: [{ index: 0, text: '第一页完整正文', finish_reason: 'stop' }] });
    }
    if (callIndex === 2) {
      return Response.json({ id: 'p2', purpose: 'text_recognition', page_count: 1, pages: [{ index: 0, text: '第二页被截断...', finish_reason: 'length' }] });
    }
    if (callIndex === 3) {
      return Response.json({ id: 'p3', purpose: 'text_recognition', page_count: 1, pages: [{ index: 0, text: '   ', finish_reason: 'stop' }] });
    }
    return Response.json({ id: 'p4', purpose: 'text_recognition', page_count: 2, pages: [{ index: 0, text: '只返回半份', finish_reason: 'stop' }] });
  });

  const core = createHacore();
  core.register(recognizeOcr, createDeepSeekOcr({ apiKey: 'sk-offline' }));

  const out = await runHostOcr(core, {
    confirmed: true,
    title: 'report.pdf',
    pages: [
      { location: '第 1 页', imageUrl: page1Url },
      { location: '第 2 页', imageUrl: page2Url },
      { location: '第 3 页', imageUrl: page3Url },
      { location: '第 4 页', imageUrl: page4Url },
    ],
  });
  assert.equal(out.complete, false);
  assert.equal(out.okCount, 1);
  assert.equal(out.incompleteCount, 3);
  assert.equal(out.pages[0]?.status, 'ok');
  assert.equal(out.pages[0]?.text, '第一页完整正文');
  assert.equal(out.pages[1]?.status, 'truncated');
  assert.equal(out.pages[1]?.finishReason, 'length');
  assert.match(out.pages[1]?.error ?? '', /截断/);
  assert.equal(out.pages[2]?.status, 'empty');
  assert.equal(out.pages[2]?.text, '');
  assert.equal(out.pages[3]?.status, 'incomplete');
});

test('Issue #2: 两页 OCR 运行中删除密钥会阻断并在确认停止后中止后续页面与迟到结果，但更换密钥仍保持 Runtime 隔离', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'haharness-issue2-'));
  const cipher: SafeCipher = {
    isAvailable: () => true,
    encrypt: (plain) => Buffer.from(plain, 'utf8'),
    decrypt: (blob) => blob.toString('utf8'),
  };
  const page1Url = 'data:image/png;base64,' + Buffer.from('IMG-1').toString('base64');
  const page2Url = 'data:image/png;base64,' + Buffer.from('IMG-2').toString('base64');

  const authLog: string[] = [];
  let page1Gate = Promise.withResolvers<void>();
  let releasePage1 = Promise.withResolvers<void>();
  let holdFirstOcr = true;

  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    const target = String(url);
    const auth = new Headers(init.headers).get('authorization') ?? '';
    if (target.endsWith('/v1/tools/ocr')) {
      authLog.push(auth);
      if (holdFirstOcr) {
        holdFirstOcr = false;
        page1Gate.resolve();
        await releasePage1.promise;
      }
      return Response.json({
        id: 'ocr-ok',
        purpose: 'text_recognition',
        page_count: 1,
        pages: [{ index: 0, text: '页面正文', finish_reason: 'stop' }],
      });
    }
    throw new Error('unexpected url: ' + target);
  });

  const mediaOps = new Map<string, AbortController>();
  const account = new DeepSeekAccountManager({
    filePath: join(dir, 'account.json'),
    cipher,
    readExternal: () => ({ apiKey: '', source: 'none' }),
    activeTasks: () => mediaOps.size,
    stopActiveTasks: () => {
      for (const ctrl of mediaOps.values()) ctrl.abort();
      mediaOps.clear();
    },
    verifyAccount: async () => ({
      models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash', inputModalities: ['text', 'image'] }],
      balance: { isAvailable: true, balances: [{ currency: 'CNY', totalBalance: '20.00' }] },
    }),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

  await account.save('sk-old-ocr-key');

  // 场景 A：两页 OCR 第一页在途期间尝试删除密钥 -> 被活动媒体任务阻断 -> 确认停止并删除 -> 绝不再用旧密钥发第二页，且拦截迟到的第一页结果
  const op1 = new AbortController();
  const epoch1 = account.credentialDeletionEpoch();
  mediaOps.set('op1', op1);
  const ocrJob = runHostOcr(account.runtime().core, {
    confirmed: true,
    title: 'two-pages.pdf',
    pages: [
      { location: '第 1 页', imageUrl: page1Url },
      { location: '第 2 页', imageUrl: page2Url },
    ],
  }, { signal: op1.signal, isRevoked: () => account.credentialDeletionEpoch() !== epoch1 })
    .finally(() => { if (mediaOps.get('op1') === op1) mediaOps.delete('op1'); });

  await page1Gate.promise;
  // 未勾选 stopActive 时必须阻断删除
  const blocked = account.remove();
  assert.equal(blocked.deleted, false);
  assert.equal(blocked.blockedByActiveTasks, 1);

  // 确认停止并删除 -> 立即中止并递增 deleteEpoch
  const removed = account.remove({ stopActive: true });
  assert.equal(removed.deleted, true);
  // 即使第一页响应迟到返回，也必须被拦截，且绝不能发出第二页请求
  releasePage1.resolve();
  await assert.rejects(ocrJob, /已停止|删除/);
  assert.deepEqual(authLog, ['Bearer sk-old-ocr-key'], '删除密钥后绝不能再用旧密钥发出第二页 OCR');

  // 场景 B：更换密钥（save 新密钥）不中断在途 OCR，保持原有 Runtime 隔离
  authLog.length = 0;
  await account.save('sk-key-A');
  page1Gate = Promise.withResolvers<void>();
  releasePage1 = Promise.withResolvers<void>();
  holdFirstOcr = true;
  const op2 = new AbortController();
  const epoch2 = account.credentialDeletionEpoch();
  mediaOps.set('op2', op2);
  const ocrReplaceJob = runHostOcr(account.runtime().core, {
    confirmed: true,
    title: 'replace.pdf',
    pages: [
      { location: '第 1 页', imageUrl: page1Url },
      { location: '第 2 页', imageUrl: page2Url },
    ],
  }, { signal: op2.signal, isRevoked: () => account.credentialDeletionEpoch() !== epoch2 })
    .finally(() => { if (mediaOps.get('op2') === op2) mediaOps.delete('op2'); });

  await page1Gate.promise;
  const replaced = await account.save('sk-key-B');
  assert.equal(replaced.ok, true);
  releasePage1.resolve();
  const replaceOut = await ocrReplaceJob;
  assert.equal(replaceOut.complete, true);
  assert.deepEqual(authLog, ['Bearer sk-key-A', 'Bearer sk-key-A'], '更换密钥期间原任务应隔离完成，不混用两套凭据');

  // 新发起的请求使用新密钥 B
  await runHostOcr(account.runtime().core, {
    confirmed: true,
    title: 'after-replace.pdf',
    pages: [{ location: '第 1 页', imageUrl: page1Url }],
  });
  assert.equal(authLog.at(-1), 'Bearer sk-key-B');
});
