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
      const userMsg = body.messages.findLast((m) => m.role === 'user');
      const userText = typeof userMsg?.content === 'string'
        ? userMsg.content
        : Array.isArray(userMsg?.content)
          ? userMsg.content.map((p) => p?.text ?? '').join('\n')
          : '';
      const hasImage = Array.isArray(userMsg?.content) && userMsg.content.some((p) => p.type === 'image_url');
      const toolNames = (body.tools ?? []).map((t) => t.function?.name).filter(Boolean);
      globalThis.s4Calls.push({ kind: 'chat', model: body.model, hasImage, userText, toolNames });
      const last = body.messages.at(-1);
      if (last?.role === 'user' && (userText.includes('阶段四独立检索') || userText.includes('联网核对附件')) && toolNames.includes('web_search')) {
        const tool_calls = [{ index: 0, id: 's4-ws', type: 'function', function: { name: 'web_search', arguments: '{"text":"Hacore 独立搜索"}' } }];
        return new Response('data: ' + JSON.stringify({ model: body.model, choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
      }
      if (last?.role === 'tool' && last.tool_call_id === 's4-ws' && toolNames.includes('web_read')) {
        const tool_calls = [{ index: 0, id: 's4-wr', type: 'function', function: { name: 'web_read', arguments: '{"text":"w1"}' } }];
        return new Response('data: ' + JSON.stringify({ model: body.model, choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
      }
      const text = last?.role === 'tool'
        ? '已通过独立 Search 与 Fetch 核对 [独立搜索结果页](https://example.org/stage4-doc)。'
        : '收到：' + userText.slice(0, 60);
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

    // 5. CHAT-019: 普通联网与附件共存（先开联网再加图 / 先加文档再开联网 / 联网追问复用与排除旧文件 / Pro 辅助识图）
    const webBtn = page.getByRole('button', { name: '联网', exact: true });
    // 5a. 先开联网再上传图片（Flash 原生看图 + 联网搜索）
    await app.evaluate(() => { globalThis.s4Calls = []; });
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await webBtn.click();
    assert.equal(await webBtn.getAttribute('aria-pressed'), 'true');
    await page.locator('input[type=file]').setInputFiles({ name: 'shop-item.png', mimeType: 'image/png', buffer: card });
    await page.locator('.material.image-thumb img').waitFor();
    assert.ok(!await webBtn.isDisabled(), 'CHAT-019: 上传图片后普通联网不得被禁用');
    assert.equal(await webBtn.getAttribute('aria-pressed'), 'true', 'CHAT-019: 先开联网再加图必须保持开启状态');
    await page.getByText('将发送至 DeepSeek，本轮不写入个人记忆').waitFor();
    await input.fill('联网核对附件商品价格');
    await input.press('Enter');
    await page.getByText(/已通过独立 Search 与 Fetch 核对/).waitFor();
    const imgWebChats = (await app.evaluate(() => globalThis.s4Calls)).filter((c) => c.kind === 'chat');
    assert.equal(imgWebChats[0].hasImage, true);
    assert.ok(imgWebChats[0].toolNames.includes('web_search') && imgWebChats[0].toolNames.includes('web_read'));
    assert.ok(!imgWebChats[0].toolNames.includes('memory_save'));
    assert.equal(await webBtn.getAttribute('aria-pressed'), 'false', '发送后联网开关自动复位');
    await page.locator('.sources-panel summary', { hasText: /来源 · 1/ }).waitFor();

    // 5b. 先上传文档再开联网 + 后续开启联网复用与排除旧文件
    await app.evaluate(() => { globalThis.s4Calls = []; });
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await page.locator('input[type=file]').setInputFiles({
      name: 'claim.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('CLAIM-DOC-019: 系统采用单调版本号同步缓存。'),
    });
    await page.getByText('将发送至 DeepSeek，本轮不写入个人记忆').waitFor();
    assert.ok(!await webBtn.isDisabled());
    await webBtn.click();
    assert.equal(await webBtn.getAttribute('aria-pressed'), 'true');
    await input.fill('联网核对附件里的说法');
    await input.press('Enter');
    await page.getByText(/已通过独立 Search 与 Fetch 核对/).waitFor();
    const docWebChats = (await app.evaluate(() => globalThis.s4Calls)).filter((c) => c.kind === 'chat');
    assert.match(docWebChats[0].userText, /CLAIM-DOC-019/);
    assert.ok(docWebChats[0].toolNames.includes('web_search'));
    assert.ok(!docWebChats[0].toolNames.includes('memory_save'));

    // 追问轮：开启普通联网时「包含会话文件」保持可用且默认包含 -> 实际请求同时带旧文档与联网工具
    await app.evaluate(() => { globalThis.s4Calls = []; });
    const reuseBtn = page.getByRole('button', { name: '包含会话文件', exact: true });
    assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'true');
    await webBtn.click();
    assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'true');
    assert.ok(!await reuseBtn.isDisabled());
    await input.fill('继续结合文档上网查细节');
    await input.press('Enter');
    await page.locator('article').nth(1).getByText(/收到：/).waitFor();
    const followInclude = (await app.evaluate(() => globalThis.s4Calls)).find((c) => c.kind === 'chat');
    assert.match(followInclude.userText, /CLAIM-DOC-019/);
    assert.ok(followInclude.toolNames.includes('web_search') && followInclude.toolNames.includes('attachment_read'));

    // 追问轮：主动点击排除旧文件 + 开启联网 -> 不附带旧文档且不开放 attachment_*，仅保留联网工具
    await app.evaluate(() => { globalThis.s4Calls = []; });
    await reuseBtn.click();
    assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'false');
    await webBtn.click();
    await input.fill('不看旧文档直接上网搜');
    await input.press('Enter');
    await page.locator('article').nth(2).getByText(/收到：/).waitFor();
    const followExclude = (await app.evaluate(() => globalThis.s4Calls)).find((c) => c.kind === 'chat');
    assert.doesNotMatch(followExclude.userText, /CLAIM-DOC-019/);
    assert.ok(followExclude.toolNames.includes('web_search'));
    assert.ok(!followExclude.toolNames.includes('attachment_read') && !followExclude.toolNames.includes('attachment_list'));

    // 5c. Pro 纯文本模型 + 图片 + 开启普通联网：保留「允许 Flash 辅助识图」选项
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await picker.click();
    await page.locator('.model-popover').getByRole('button', { name: '切换模型' }).click();
    await page.locator('.model-popover').getByRole('option', { name: /DeepSeek Pro/ }).click();
    await page.keyboard.press('Escape');
    await page.locator('.model-popover').waitFor({ state: 'detached' });
    await webBtn.click();
    await page.locator('input[type=file]').setInputFiles({ name: 'pro-item.png', mimeType: 'image/png', buffer: card });
    await page.getByLabel('允许 Flash 辅助识图').waitFor();
    assert.equal(await webBtn.getAttribute('aria-pressed'), 'true');
    assert.ok(!await webBtn.isDisabled());
    await page.getByTitle('移除 pro-item.png').click();
    await webBtn.click();
  } finally {
    await app.evaluate(() => {
      if (globalThis.s4OriginalFetch) {
        globalThis.fetch = globalThis.s4OriginalFetch;
        delete globalThis.s4OriginalFetch;
      }
    });
  }
}
