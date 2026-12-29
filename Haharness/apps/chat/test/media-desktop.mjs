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

    // 2. 以图搜图：显式确认（先取消确认无外发 -> 再确认搜图 -> 零第三方 <img> -> 添为文字引用）
    await app.evaluate(() => { globalThis.s4Calls = []; });
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await page.locator('input[type=file]').setInputFiles({ name: 'kite.png', mimeType: 'image/png', buffer: card });
    await page.getByText(/1 张图/).waitFor();
    await page.locator('.material summary').click();
    await page.getByRole('button', { name: '以图搜图' }).click();
    await page.getByText(/不自动加载外部图片/).waitFor();
    await page.locator('.media-panel').getByRole('button', { name: '取消', exact: true }).click();
    assert.equal((await app.evaluate(() => globalThis.s4Calls)).length, 0);

    await page.getByRole('button', { name: '以图搜图' }).click();
    await page.getByLabel('搜图补充词').fill('蓝底卡片');
    await page.getByRole('button', { name: '确认搜图', exact: true }).click();
    await page.getByText('蓝底卡片原图出处').waitFor();
    // 严格核验未自动加载任何外部 http(s) 图片
    const externalImgs = await page.locator('img[src^="http"]').count();
    assert.equal(externalImgs, 0, '禁止自动加载第三方外部图片资源');
    const imgSearchCalls = await app.evaluate(() => globalThis.s4Calls);
    assert.equal(imgSearchCalls.length, 1);
    assert.equal(imgSearchCalls[0].kind, 'search:image_to_image');
    assert.equal(imgSearchCalls[0].hasBase64, true);

    await page.getByRole('button', { name: '添为文字引用', exact: true }).click();
    await page.getByText(/以图搜图来源 · kite\.png/).waitFor();

    // 3. OCR 文字识别：先测试拒绝取消（零外发）-> 失败保留原图 -> 成功替换文字并保留来源
    await app.evaluate(() => { globalThis.s4Calls = []; globalThis.s4FailOcrOnce = true; });
    await page.getByRole('button', { name: 'OCR 识别文字' }).click();
    await page.getByText(/未选页面绝不外发/).waitFor();
    await page.locator('.media-panel').getByRole('button', { name: '取消', exact: true }).click();
    assert.equal((await app.evaluate(() => globalThis.s4Calls)).length, 0);

    // 失败时原图片保留
    await page.getByRole('button', { name: 'OCR 识别文字' }).click();
    await page.getByLabel('OCR 识别模式').selectOption('rich_layout_recognition');
    await page.getByRole('button', { name: '确认识别', exact: true }).click();
    await page.locator('.media-feedback.error').waitFor();
    assert.equal(await page.locator('.material > img').count(), 1, 'OCR 失败时应保留原本地图片');

    // 重试成功：图片片段替换为文字，附带页码/来源，图片计数降为 0
    await page.getByRole('button', { name: '确认识别', exact: true }).click();
    await page.getByText(/已完成 1 页 OCR 文字识别/).waitFor();
    await page.getByText('扫描卡片文字：KITE 839 编号确认').waitFor();
    assert.equal(await page.locator('.material > img').count(), 0);
    const ocrCalls = await app.evaluate(() => globalThis.s4Calls);
    assert.equal(ocrCalls.length, 2);
    assert.deepEqual(ocrCalls[1].keys, ['file', 'purpose']);
    assert.equal(ocrCalls[1].purpose, 'rich_layout_recognition');

    // 4. Issue #5: 两页扫描 PDF 中第 1 页完整成功、第 2 页 finish_reason=length 截断
    // 仅替换第 1 页，严格保留第 2 页原图并明确提示截断与可查看截断片段
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await app.evaluate(() => {
      globalThis.s4Calls = [];
      globalThis.s4OcrResponses = [
        { id: 'ocr-p1', purpose: 'text_recognition', page_count: 1, pages: [{ index: 0, text: '第一页完整扫描正文', finish_reason: 'stop' }] },
        { id: 'ocr-p2', purpose: 'text_recognition', page_count: 1, pages: [{ index: 0, text: '第二页半截文本...', finish_reason: 'length' }] },
      ];
    });
    await page.locator('input[type=file]').setInputFiles({
      name: 'two-page-scan.pdf',
      mimeType: 'application/pdf',
      buffer: twoPageScan(),
    });
    await page.getByText(/2 张图/).waitFor({ timeout: 15000 });
    const pdfCard = page.locator('.material').filter({ hasText: 'two-page-scan.pdf' });
    await pdfCard.locator('summary').click();
    await pdfCard.getByRole('button', { name: 'OCR 识别文字' }).click();
    await pdfCard.getByRole('button', { name: '确认识别', exact: true }).click();
    await pdfCard.getByText(/已完成 1 页 OCR 替换，另有 1 页未完整识别并已保留原图/).waitFor();
    await pdfCard.locator('.media-feedback.error').filter({ hasText: /截断|length/ }).waitFor();
    await pdfCard.getByText('第一页完整扫描正文').waitFor();
    // 第 2 页原图必须保留（仍剩 1 张图，绝不替换为截断正文）
    await page.getByText(/1 张图/).waitFor();
    assert.equal(await pdfCard.locator('.segments img').count(), 1, '截断页必须保留原始图片');
    await pdfCard.locator('.ocr-partial summary').click();
    await pdfCard.locator('.ocr-partial').getByText('第二页半截文本...').waitFor();
  } finally {
    await app.evaluate(() => {
      if (globalThis.s4OriginalFetch) {
        globalThis.fetch = globalThis.s4OriginalFetch;
        delete globalThis.s4OriginalFetch;
      }
    });
  }
}
