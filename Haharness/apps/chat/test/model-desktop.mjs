import assert from 'node:assert/strict';

export async function checkModelSelectionDesktop(page, app) {
  await app.evaluate(() => {
    globalThis.m2Requests = [];
    globalThis.m2Models = [
      { id: 'deepseek-flash', name: 'DeepSeek Flash', input_modalities: ['text', 'image'] },
      { id: 'deepseek-v4-pro', name: 'DeepSeek Pro', input_modalities: ['text'] },
    ];
    globalThis.m2Hold = false;
    globalThis.m2Finish = undefined;
    globalThis.m2OriginalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const target = String(url);
      if (target.endsWith('/models')) {
        return Response.json({ object: 'list', data: globalThis.m2Models });
      }
      if (target.endsWith('/user/balance')) {
        return Response.json({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: '50.00', granted_balance: '0.00', topped_up_balance: '50.00' }],
        });
      }
      const body = JSON.parse(String(init.body));
      const userMsg = body.messages.findLast((m) => m.role === 'user');
      globalThis.m2Requests.push({
        model: body.model,
        thinking: body.thinking?.type,
        effort: body.reasoning_effort,
        system: body.messages[0]?.content ?? '',
        userText: typeof userMsg?.content === 'string' ? userMsg.content : JSON.stringify(userMsg?.content),
        hasWeb: !!body.tools?.some((t) => t.function?.name === 'web_search'),
      });
      const signal = init.signal;
      return new Response(new ReadableStream({
        start(controller) {
          const write = (content, finish_reason = null) => {
            const chunk = { model: body.model, choices: [{ delta: { content }, finish_reason }] };
            controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(chunk) + '\n\n'));
          };
          if (body.thinking?.type === 'enabled') {
            const step = { model: body.model, choices: [{ delta: { reasoning_content: 'cot' }, finish_reason: null }] };
            controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(step) + '\n\n'));
          }
          write(`模型回复(${body.model}/${body.reasoning_effort ?? body.thinking?.type})`);
          signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
          const done = () => {
            write('。', 'stop');
            controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
            controller.close();
          };
          if (!globalThis.m2Hold) done();
          else globalThis.m2Finish = done;
        },
      }));
    };
  });

  try {
    const input = page.getByLabel('消息', { exact: true });
    const modelSelect = page.getByLabel('主模型', { exact: true });
    const effortSelect = page.getByLabel('思考强度', { exact: true });

    // 1. 新对话默认 Flash + 关闭思考，切换 Pro + 最高思考并在同一会话发送
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    assert.equal(await modelSelect.inputValue(), 'deepseek-flash');
    assert.equal(await effortSelect.inputValue(), 'off');

    await input.fill('会话A第一问');
    await input.press('Enter');
    await page.getByText('模型回复(deepseek-flash/disabled)。').waitFor();

    // 同会话切到 Pro + 最高强度思考，不清空历史且不授予联网
    await modelSelect.selectOption('deepseek-v4-pro');
    await effortSelect.selectOption('max');
    await input.fill('会话A第二问Pro');
    await input.press('Enter');
    await page.getByText('模型回复(deepseek-v4-pro/max)。').waitFor();
    assert.equal(await page.locator('article').count(), 2);

    const reqs1 = await app.evaluate(() => globalThis.m2Requests);
    assert.equal(reqs1[0].model, 'deepseek-flash');
    assert.equal(reqs1[0].thinking, 'disabled');
    assert.equal(reqs1[0].effort, undefined);
    assert.equal(reqs1[1].model, 'deepseek-v4-pro');
    assert.equal(reqs1[1].thinking, 'enabled');
    assert.equal(reqs1[1].effort, 'max');
    assert.match(reqs1[1].system, /当前底层模型 deepseek-v4-pro/);
    assert.equal(reqs1[1].hasWeb, false);

    // 验证回答详情面板可回查请求模型、返回模型、请求思考强度与实测状态
    await page.getByTitle('查看上下文用量').click();
    const report = page.locator('#context-report');
    await report.waitFor();
    await report.getByText(/模型 · 请求 DeepSeek Pro · 服务端返回 deepseek-v4-pro/).waitFor();
    await report.getByText(/思考 · 请求 最高 · 已确认思考流/).waitFor();
    await page.keyboard.press('Escape');

    // 会话 A 记住了模型 Pro；新建会话 B 默认回到 Flash + off
    assert.equal(await modelSelect.inputValue(), 'deepseek-v4-pro');
    assert.equal(await effortSelect.inputValue(), 'off');

    // 2. A 会话运行中（Flash + low）切换 B 会话发送 Pro + high，验证请求隔离与排队独立选模
    await modelSelect.selectOption('deepseek-flash');
    await effortSelect.selectOption('low');
    await app.evaluate(() => { globalThis.m2Requests = []; globalThis.m2Hold = true; });
    await input.fill('会话A运行中任务');
    await input.press('Enter');
    await page.getByText('模型回复(deepseek-flash/low)').waitFor();

    // 运行中主框模型与强度均禁用并显示本轮固定值
    assert.ok(await modelSelect.isDisabled());
    assert.ok(await effortSelect.isDisabled());
    assert.equal(await modelSelect.inputValue(), 'deepseek-flash');
    assert.equal(await effortSelect.inputValue(), 'low');

    // 排队消息单独选择 Pro + max
    await input.fill('会话A排队Pro消息');
    await page.getByTitle('本轮成功后自动发送').click();
    const qCard = page.locator('.queue-card');
    await qCard.waitFor();
    await qCard.getByLabel('排队消息模型').selectOption('deepseek-v4-pro');
    await qCard.getByLabel('排队消息思考强度').selectOption('max');

    // 切到新会话 B 选择 Pro + high 发送（不阻塞且不污染会话 A）
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    assert.equal(await modelSelect.inputValue(), 'deepseek-flash');
    await modelSelect.selectOption('deepseek-v4-pro');
    await effortSelect.selectOption('high');
    await app.evaluate(() => { globalThis.m2Hold = false; });
    await input.fill('会话B并行Pro');
    await input.press('Enter');
    await page.getByText('模型回复(deepseek-v4-pro/high)。').waitFor();

    // 切回会话 A 完成运行中任务 -> 排队消息自动以 Pro + max 发出
    await page.getByTitle('会话A第一问').click();
    await app.evaluate(() => { globalThis.m2Finish?.(); });
    await page.getByText('模型回复(deepseek-v4-pro/max)。').nth(1).waitFor();

    const reqs2 = await app.evaluate(() => globalThis.m2Requests);
    assert.equal(reqs2.find((r) => r.userText.includes('会话A运行中任务')).model, 'deepseek-flash');
    assert.equal(reqs2.find((r) => r.userText.includes('会话A运行中任务')).effort, 'low');
    assert.equal(reqs2.find((r) => r.userText.includes('会话B并行Pro')).model, 'deepseek-v4-pro');
    assert.equal(reqs2.find((r) => r.userText.includes('会话B并行Pro')).effort, 'high');
    assert.equal(reqs2.find((r) => r.userText.includes('会话A排队Pro消息')).model, 'deepseek-v4-pro');
    assert.equal(reqs2.find((r) => r.userText.includes('会话A排队Pro消息')).effort, 'max');

    // 3. 模型不可用时不静默替换：刷新账户只返回 Flash -> 选 Pro 提示不可用且保留输入
    await app.evaluate(() => {
      globalThis.m2Models = [{ id: 'deepseek-flash', name: 'DeepSeek Flash', input_modalities: ['text', 'image'] }];
    });
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '设置' });
    await settings.getByRole('button', { name: '模型', exact: true }).click();
    await settings.getByRole('button', { name: '刷新余额', exact: true }).click();
    await settings.getByText('已刷新 DeepSeek 模型与余额状态。').waitFor();
    await page.getByTitle('关闭设置').click();

    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await modelSelect.selectOption('deepseek-v4-pro');
    await input.fill('不可用模型保留草稿');
    await page.getByRole('alert').filter({ hasText: /DeepSeek Pro 当前不可用/ }).waitFor();
    assert.ok(await page.getByTitle('发送消息 (Enter)').isDisabled());
    assert.equal(await input.textContent(), '不可用模型保留草稿');

    // 恢复可用模型，避免影响后续测试
    await app.evaluate(() => {
      globalThis.m2Models = [
        { id: 'deepseek-flash', name: 'DeepSeek Flash', input_modalities: ['text', 'image'] },
        { id: 'deepseek-v4-pro', name: 'DeepSeek Pro', input_modalities: ['text'] },
      ];
    });
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await settings.getByRole('button', { name: '模型', exact: true }).click();
    await settings.getByRole('button', { name: '刷新余额', exact: true }).click();
    await settings.getByText('已刷新 DeepSeek 模型与余额状态。').waitFor();
    await page.getByTitle('关闭设置').click();
    await input.fill('');
  } finally {
    await app.evaluate(() => {
      if (globalThis.m2OriginalFetch) {
        globalThis.fetch = globalThis.m2OriginalFetch;
        delete globalThis.m2OriginalFetch;
      }
    });
  }
}
