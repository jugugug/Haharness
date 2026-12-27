import assert from 'node:assert/strict';
import { card as blueCard } from './fixtures.mjs';

export async function checkVisionDesktop(page, app) {
  await app.evaluate(() => {
    globalThis.v3Requests = [];
    globalThis.v3OriginalFetch = globalThis.fetch;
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
      const body = JSON.parse(String(init.body));
      const userMsg = body.messages.findLast((m) => m.role === 'user');
      const hasImageContent = Array.isArray(userMsg?.content) && userMsg.content.some((p) => p.type === 'image_url');
      globalThis.v3Requests.push({
        model: body.model,
        stream: body.stream,
        hasImageContent,
        hasVisionTool: !!body.tools?.some((t) => t.function?.name === 'vision_inspect'),
      });
      // 非流式辅助识图请求（DeepSeek Flash）
      if (!body.stream && body.model === 'deepseek-flash' && hasImageContent) {
        return Response.json({
          model: 'deepseek-flash',
          usage: { prompt_tokens: 120, total_tokens: 180 },
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '蓝底白字卡片，字样 KITE 839。' } }],
        });
      }
      // Pro 收到图片引用后调用 vision_inspect
      const last = body.messages.at(-1);
      if (body.model === 'deepseek-v4-pro' && last?.role === 'user' && body.tools?.some((t) => t.function?.name === 'vision_inspect')) {
        const tool_calls = [{
          index: 0, id: 'vi-1', type: 'function',
          function: { name: 'vision_inspect', arguments: JSON.stringify({ ref: 'img1', question: '识别卡片颜色和文字' }) },
        }];
        return new Response('data: ' + JSON.stringify({ model: 'deepseek-v4-pro', choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
      }
      const text = last?.role === 'tool'
        ? '根据 DeepSeek Flash 辅助识图结果，该卡片为蓝底白字 KITE 839。'
        : body.model === 'deepseek-flash'
          ? 'Flash 直接看图：蓝底白字 KITE 839。'
          : 'Pro 文本回复完成。';
      return new Response(
        'data: ' + JSON.stringify({ model: body.model, choices: [{ delta: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 200, total_tokens: 260 } }) + '\n\ndata: [DONE]\n\n',
      );
    };
  });

  try {
    const input = page.getByLabel('消息', { exact: true });
    const picker = page.locator('.composer .model-picker-trigger');
    const selectModel = async (trigger, labelRe) => {
      await trigger.click();
      const pop = page.locator('.model-popover');
      await pop.waitFor();
      await pop.getByRole('button', { name: '切换模型' }).click();
      await pop.getByRole('option', { name: labelRe }).click();
      await page.keyboard.press('Escape');
      await pop.waitFor({ state: 'detached' });
    };

    // 1. Flash 原生看图路径
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await selectModel(picker, /DeepSeek Flash/);
    const card = blueCard();
    await page.locator('input[type=file]').setInputFiles({ name: 'kite.png', mimeType: 'image/png', buffer: card });
    await page.getByText(/1 张图/).waitFor();
    assert.equal(await page.getByLabel('允许 Flash 辅助识图').count(), 0);
    await input.fill('识别这张卡片');
    await input.press('Enter');
    await page.getByText('Flash 直接看图：蓝底白字 KITE 839。').waitFor();

    const flashReqs = await app.evaluate(() => globalThis.v3Requests);
    assert.equal(flashReqs.length, 1);
    assert.equal(flashReqs[0].model, 'deepseek-flash');
    assert.equal(flashReqs[0].hasImageContent, true);
    assert.equal(flashReqs[0].hasVisionTool, false);

    // 2. Pro 辅助识图路径：默认未勾选辅助识图 -> 展示说明与确认卡 -> 批准后走 Flash 辅助并标记辅助服务
    await app.evaluate(() => { globalThis.v3Requests = []; });
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await selectModel(picker, /DeepSeek Pro/);
    await page.locator('input[type=file]').setInputFiles({ name: 'kite.png', mimeType: 'image/png', buffer: card });
    await page.getByLabel('允许 Flash 辅助识图').waitFor();
    await page.getByText(/当前模型不支持直接读图/).waitFor();
    await input.fill('请 Pro 核对这张图');
    await input.press('Enter');
    await page.getByText(/允许本次使用DeepSeek Flash 辅助识图吗/).waitFor();
    await page.getByRole('button', { name: '允许本次任务', exact: true }).click();
    await page.getByText('根据 DeepSeek Flash 辅助识图结果，该卡片为蓝底白字 KITE 839。').waitFor();

    const proReqs = await app.evaluate(() => globalThis.v3Requests);
    assert.equal(proReqs.length, 3);
    assert.equal(proReqs[0].model, 'deepseek-v4-pro');
    assert.equal(proReqs[0].hasImageContent, false);
    assert.equal(proReqs[0].hasVisionTool, true);
    assert.equal(proReqs[1].model, 'deepseek-flash');
    assert.equal(proReqs[1].hasImageContent, true);
    assert.equal(proReqs[2].model, 'deepseek-v4-pro');
    assert.equal(proReqs[2].hasImageContent, false);

    await page.locator('.run-log summary').click();
    await page.locator('.aux-badge').getByText(/辅助 · DeepSeek Flash/).waitFor();
    await page.getByTitle('查看上下文用量').click();
    await page.locator('#context-report').getByText(/辅助服务 · DeepSeek Flash/).waitFor();
    await page.keyboard.press('Escape');
  } finally {
    await app.evaluate(() => {
      if (globalThis.v3OriginalFetch) {
        globalThis.fetch = globalThis.v3OriginalFetch;
        delete globalThis.v3OriginalFetch;
      }
    });
  }
}
