import assert from 'node:assert/strict';
import { card as blueCard, twoPageScan } from './fixtures.mjs';

export async function checkMediaDesktop(page, app) {
  await app.evaluate(() => {
    globalThis.s4Calls = [];
    globalThis.s4FailOcrOnce = false;
    globalThis.s4OcrResponses = [];
    globalThis.s4OriginalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const target = String(url);
      if (target.endsWith('/models')) {
        return Response.json({
          object: 'list',
          data: [
            { id: 'deepseek-flash', name: 'DeepSeek Flash', input_modalities: ['text', 'image'] },
            { id: 'deepseek-v4-pro', name: 'DeepSeek Pro', input_modalities: ['text'] },
          ],
        });
      }
      if (target.endsWith('/user/balance')) {
        return Response.json({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: '50.00', granted_balance: '0.00', topped_up_balance: '50.00' }],
        });
      }
      if (target.endsWith('/v1/tools/ocr')) {
        const keys = init.body instanceof FormData ? Array.from(init.body.keys()).sort() : [];
        const purpose = init.body instanceof FormData ? String(init.body.get('purpose')) : '';
        globalThis.s4Calls.push({ kind: 'ocr', keys, purpose });
        if (globalThis.s4FailOcrOnce) {
          globalThis.s4FailOcrOnce = false;
          return new Response('', { status: 503 });
        }
        if (globalThis.s4OcrResponses.length) {
          return Response.json(globalThis.s4OcrResponses.shift());
        }
        return Response.json({
          id: 'ocr-ui-1',
          purpose,
          page_count: 1,
          pages: [{ index: 0, text: '扫描卡片文字：KITE 839 编号确认', finish_reason: 'stop' }],
          usage: { input_tokens: 90, output_tokens: 18 },
        });
      }
      if (target.endsWith('/v1/tools/search')) {
        const body = JSON.parse(String(init.body));
        globalThis.s4Calls.push({ kind: 'search:' + body.type, hasBase64: !!body.image?.base64, query: body.query ?? '' });
        if (body.type === 'image_to_image') {
          return Response.json({
            results: [{
              title: '蓝底卡片原图出处',
              url: 'https://source.example.org/kite-839',
              site_name: 'Kite Archive',
              snippet: '公开归档记录：蓝底白字 KITE 839',
              image: { url: 'https://cdn.example.org/kite-839.png', alt: '蓝底卡片', width: 600, height: 400 },
            }],
          });
        }
        return Response.json({
          results: [{
            title: '独立搜索结果页',
            url: 'https://example.org/stage4-doc',
            snippet: '独立 Search 服务返回的公开摘要',
            site_name: 'Example',
          }],
        });
      }
      if (target.endsWith('/v1/tools/fetch')) {
        const body = JSON.parse(String(init.body));
        globalThis.s4Calls.push({ kind: 'fetch', url: body.url });
        return Response.json({
          title: '独立搜索结果页',
          content: '# 独立抓取正文\n\nHacore 独立抓取验证成功。',
        });
      }
      const body = JSON.parse(String(init.body));
      globalThis.s4Calls.push({ kind: 'chat', model: body.model });
      const last = body.messages.at(-1);
      if (last?.role === 'user' && String(last.content).includes('阶段四独立检索') && body.tools?.some((t) => t.function?.name === 'web_search')) {
        const tool_calls = [{ index: 0, id: 's4-ws', type: 'function', function: { name: 'web_search', arguments: '{"text":"Hacore 独立搜索"}' } }];
        return new Response('data: ' + JSON.stringify({ model: body.model, choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
      }
      if (last?.role === 'tool' && last.tool_call_id === 's4-ws' && body.tools?.some((t) => t.function?.name === 'web_read')) {
        const tool_calls = [{ index: 0, id: 's4-wr', type: 'function', function: { name: 'web_read', arguments: '{"text":"w1"}' } }];
        return new Response('data: ' + JSON.stringify({ model: body.model, choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
      }
      const text = last?.role === 'tool'
        ? '已通过独立 Search 与 Fetch 核对 [独立搜索结果页](https://example.org/stage4-doc)。'
        : '收到：' + String(last?.content ?? '').slice(0, 60);
      return new Response(
        'data: ' + JSON.stringify({ model: body.model, choices: [{ delta: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 180, total_tokens: 240 } }) + '\n\ndata: [DONE]\n\n',
      );
    };
  });

  try {
    const input = page.getByLabel('消息', { exact: true });
    const picker = page.locator('.composer .model-picker-trigger');
    const card = blueCard();

    // 1. Pro 主模型走独立 Search + Fetch（无额外 Flash 推理）
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await picker.click();
    await page.locator('.model-popover').getByRole('button', { name: '切换模型' }).click();
    await page.locator('.model-popover').getByRole('option', { name: /DeepSeek Pro/ }).click();
    await page.keyboard.press('Escape');
    await page.locator('.model-popover').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '联网', exact: true }).click();
    await input.fill('阶段四独立检索测试');
    await input.press('Enter');
    await page.getByText(/已通过独立 Search 与 Fetch 核对/).waitFor();

    const webCalls = await app.evaluate(() => globalThis.s4Calls);
    assert.ok(webCalls.some((c) => c.kind === 'search:text'));
    assert.ok(webCalls.some((c) => c.kind === 'fetch'));
    assert.ok(webCalls.filter((c) => c.kind === 'chat').every((c) => c.model === 'deepseek-v4-pro'));
    assert.equal(await page.locator('.run-log, .aux-badge').count(), 0);
    await page.locator('.sources-panel summary', { hasText: /来源 · 1/ }).click();
    await page.locator('.sources-panel').getByText('独立搜索结果页').waitFor();

    // 2. CHAT-018: Chat 附件移除以图搜图 / OCR 工作台按钮，仅显示自然图片缩略图与预览，绝不自动外发
    await app.evaluate(() => { globalThis.s4Calls = []; });
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await page.locator('input[type=file]').setInputFiles({ name: 'kite.png', mimeType: 'image/png', buffer: card });
    await page.locator('.material.image-thumb img').waitFor();
    assert.equal(await page.locator('.media-tools').count(), 0);
    assert.equal(await page.getByRole('button', { name: '以图搜图' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'OCR 识别文字' }).count(), 0);
    await page.locator('.material.image-thumb .thumb-open').click();
    await page.locator('.attachment-preview-dialog img').waitFor();
    assert.equal(await page.locator('.attachment-preview-dialog').getByRole('button', { name: /以图搜图|OCR/ }).count(), 0);
    await page.getByTitle('关闭预览').click();
    await page.locator('.attachment-preview-dialog').waitFor({ state: 'detached' });
    assert.equal((await app.evaluate(() => globalThis.s4Calls)).length, 0);

    // 3. 底层以图搜图与 OCR IPC 边界仍受保护（不自动加载外链图片、OCR 按页返回 finish_reason）
    const cardDataUrl = 'data:image/png;base64,' + card.toString('base64');
    const searchRes = await page.evaluate(
      (img) => window.chat.imageSearchByImage(crypto.randomUUID(), { confirmed: true, imageDataUrl: img, query: '蓝底卡片' }),
      cardDataUrl,
    );
    assert.equal(searchRes.results.length, 1);
    assert.equal(searchRes.results[0].title, '蓝底卡片原图出处');
    assert.equal(await page.locator('img[src^="http"]').count(), 0, '禁止自动加载第三方外部图片资源');

    await app.evaluate(() => {
      globalThis.s4Calls = [];
      globalThis.s4OcrResponses = [
        { id: 'ocr-p1', purpose: 'text_recognition', page_count: 1, pages: [{ index: 0, text: '第一页完整扫描正文', finish_reason: 'stop' }] },
        { id: 'ocr-p2', purpose: 'text_recognition', page_count: 1, pages: [{ index: 0, text: '第二页半截文本...', finish_reason: 'length' }] },
      ];
    });
    const ocrRes = await page.evaluate((img) => window.chat.recognizeOcr(crypto.randomUUID(), {
      confirmed: true,
      title: 'two-page-scan.pdf',
      purpose: 'text_recognition',
      pages: [
        { location: '第 1 页', imageUrl: img },
        { location: '第 2 页', imageUrl: img },
      ],
    }), cardDataUrl);
    assert.equal(ocrRes.pages[0].status, 'ok');
    assert.equal(ocrRes.pages[0].finishReason, 'stop');
    assert.equal(ocrRes.pages[1].status, 'truncated');
    assert.equal(ocrRes.pages[1].finishReason, 'length');

    // 4. 多页扫描 PDF 呈现轻量文件卡片与按需预览，无工作台噪音与自动外发
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await app.evaluate(() => { globalThis.s4Calls = []; });
    await page.locator('input[type=file]').setInputFiles({
      name: 'two-page-scan.pdf',
      mimeType: 'application/pdf',
      buffer: twoPageScan(),
    });
    const pdfCard = page.locator('.material.file-card').filter({ hasText: 'two-page-scan.pdf' });
    await pdfCard.getByText('2 部分', { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await page.locator('.media-tools').count(), 0);
    await pdfCard.locator('.file-card-open').click();
    assert.equal(await page.locator('.attachment-preview-dialog .preview-segment img').count(), 2);
    await page.getByTitle('关闭预览').click();
    await page.locator('.attachment-preview-dialog').waitFor({ state: 'detached' });
    assert.equal((await app.evaluate(() => globalThis.s4Calls)).length, 0);
  } finally {
    await app.evaluate(() => {
      if (globalThis.s4OriginalFetch) {
        globalThis.fetch = globalThis.s4OriginalFetch;
        delete globalThis.s4OriginalFetch;
      }
    });
  }
}
