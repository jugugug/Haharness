import assert from 'node:assert/strict';

const effortLabels = { off: '关闭', low: '低', high: '高', max: '最高' };

async function assertPopoverInViewport(page, label) {
  const { box, vw, vh } = await page.evaluate(() => {
    const el = document.querySelector('.model-popover');
    if (!el) return { box: null, vw: window.innerWidth, vh: window.innerHeight };
    const r = el.getBoundingClientRect();
    return {
      box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
      vw: window.innerWidth,
      vh: window.innerHeight,
    };
  });
  assert.ok(box, `${label}: 浮层必须可见`);
  assert.ok(box.left >= 0, `${label}: 浮层左侧越界 (${box.left})`);
  assert.ok(box.top >= 0, `${label}: 浮层顶部越界 (${box.top})`);
  assert.ok(box.right <= vw + 0.5, `${label}: 浮层右侧越界 (${box.right} > ${vw})`);
  assert.ok(box.bottom <= vh + 0.5, `${label}: 浮层底部越界 (${box.bottom} > ${vh})`);
  return box;
}

async function composerRect(page) {
  return page.locator('.composer').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, height: r.height };
  });
}

async function configurePicker(page, trigger, { model, effort, screenshotPopover, screenshotModels } = {}) {
  await trigger.click();
  const pop = page.locator('.model-popover');
  await pop.waitFor();
  await assertPopoverInViewport(page, '打开模型浮层');
  if (model) {
    await pop.getByRole('button', { name: '切换模型' }).click();
    await page.waitForTimeout(40);
    await assertPopoverInViewport(page, '展开模型列表');
    if (screenshotModels) await page.screenshot({ path: screenshotModels, scale: 'css' });
    const labelRe = model === 'deepseek-v4-pro' ? /DeepSeek Pro/ : /DeepSeek Flash/;
    await pop.getByRole('option', { name: labelRe }).click();
  }
  if (effort) {
    await pop.getByRole('radio', { name: effortLabels[effort], exact: true }).click();
  }
  if (screenshotPopover) await page.screenshot({ path: screenshotPopover, scale: 'css' });
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached' });
}

export async function checkModelSelectionDesktop(page, app) {
  await app.evaluate(() => {
    globalThis.m2Requests = [];
    globalThis.m2Models = [
      {
        id: 'deepseek-flash',
        name: 'DeepSeek Flash',
        input_modalities: ['text', 'image'],
        effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' },
      },
      {
        id: 'deepseek-v4-pro',
        name: 'DeepSeek Pro',
        input_modalities: ['text'],
        effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' },
      },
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
    const picker = page.locator('.composer .model-picker-trigger');

    // 先刷新一次模型列表以加载完整 effort 元数据
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settingsInit = page.getByRole('dialog', { name: '设置' });
    await settingsInit.getByRole('button', { name: '模型', exact: true }).click();
    await settingsInit.getByRole('button', { name: '刷新余额', exact: true }).click();
    await settingsInit.getByText('已刷新 DeepSeek 模型与余额状态。').waitFor();
    await page.getByTitle('关闭设置').click();

    // 1. 新对话默认 Flash + 关闭思考；收起状态清晰显示模型与思考状态，无重复独立深度思考开关
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    assert.equal(await page.locator('.composer .think-option').count(), 0, '应移除重复的独立深度思考按钮');
    assert.equal(await picker.getAttribute('data-model'), 'deepseek-flash');
    assert.equal(await picker.getAttribute('data-effort'), 'off');
    assert.match(await picker.innerText(), /DeepSeek Flash.*思考关/s);

    // 测试键盘操作滑块（ArrowRight × 3 依次到 低/高/最高，Home 回到 关闭，End 到 最高）并截取明暗与窄窗界面
    await picker.click();
    const pop = page.locator('.model-popover');
    await pop.waitFor();
    await pop.locator('.mp-stop.selected').waitFor();
    await page.keyboard.press('ArrowRight');
    assert.equal(await picker.getAttribute('data-effort'), 'low');
    await page.keyboard.press('ArrowRight');
    assert.equal(await picker.getAttribute('data-effort'), 'high');
    await page.screenshot({ path: 'build/model-popover-light.png', scale: 'css' });
    await page.keyboard.press('ArrowRight');
    assert.equal(await picker.getAttribute('data-effort'), 'max');
    await page.keyboard.press('Home');
    assert.equal(await picker.getAttribute('data-effort'), 'off');
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached' });

    // Issue #4 专项回归：600x480 窄窗 + 空白新对话（居中输入框）下，收起与展开模型列表四边均不越界、可内部滚动切换且输入框零位移
    await page.setViewportSize({ width: 600, height: 480 });
    await page.waitForTimeout(80);
    const newChatBefore = await composerRect(page);
    await picker.click();
    await pop.waitFor();
    await assertPopoverInViewport(page, '窄窗空白新对话-收起模型列表(浅色)');
    await pop.getByRole('button', { name: '切换模型' }).click();
    await page.waitForTimeout(80);
    await assertPopoverInViewport(page, '窄窗空白新对话-展开模型列表(浅色)');
    // 验证内部滚动不会误关闭浮层
    await pop.evaluate((el) => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event('scroll', { bubbles: false }));
      el.scrollTop = el.scrollHeight;
    });
    await page.waitForTimeout(30);
    await pop.waitFor();
    await page.screenshot({ path: 'build/model-popover-newchat-narrow-expanded.png', scale: 'css' });
    // 验证受限高度下仍可直接点击展开列表中的 Pro 选项并保持输入框零位移
    await pop.getByRole('option', { name: /DeepSeek Pro/ }).click();
    assert.equal(await picker.getAttribute('data-model'), 'deepseek-v4-pro');
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached' });
    // 暗色主题下同样核验窄窗空白新对话展开态四边边界
    const wasDarkNewChat = await page.locator('html.dark').count() > 0;
    if (!wasDarkNewChat) await page.getByTitle('深色外观').click();
    await page.locator('html.dark').waitFor();
    await picker.click();
    await pop.waitFor();
    await pop.getByRole('button', { name: '切换模型' }).click();
    await page.waitForTimeout(80);
    await assertPopoverInViewport(page, '窄窗空白新对话-展开模型列表(深色)');
    await page.screenshot({ path: 'build/model-popover-newchat-narrow-expanded-dark.png', scale: 'css' });
    await pop.getByRole('option', { name: /DeepSeek Flash/ }).click();
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached' });
    const newChatAfter = await composerRect(page);
    assert.deepEqual(newChatAfter, newChatBefore, '窄窗空白新对话操作模型浮层后输入框不得发生位移');
    if (!wasDarkNewChat) {
      await page.getByTitle('浅色外观').click();
      await page.locator('html.dark').waitFor({ state: 'detached' });
    }
    await page.setViewportSize({ width: 1220, height: 810 });
    await page.waitForTimeout(60);

    await input.fill('会话A第一问');
    await input.press('Enter');
    await page.getByText('模型回复(deepseek-flash/disabled)。').waitFor();

    // 同会话切到 Pro + 最高强度思考（展开模型列表截图），不清空历史且不授予联网
    await configurePicker(page, picker, {
      model: 'deepseek-v4-pro',
      effort: 'max',
      screenshotModels: 'build/model-popover-models-light.png',
    });
    assert.match(await picker.innerText(), /DeepSeek Pro.*思考最高/s);

    // 暗色主题与 600x480 窄窗（已有对话）下分别核验收起与展开四边边界并截图
    const wasDark = await page.locator('html.dark').count() > 0;
    if (!wasDark) await page.getByTitle('深色外观').click();
    await page.locator('html.dark').waitFor();
    await picker.click();
    await pop.waitFor();
    await page.waitForTimeout(180);
    await assertPopoverInViewport(page, '宽窗已有对话-深色');
    await page.screenshot({ path: 'build/model-popover-dark.png', scale: 'css' });
    await page.setViewportSize({ width: 600, height: 480 });
    await page.waitForTimeout(80);
    const threadNarrowBefore = await composerRect(page);
    await picker.click();
    await pop.waitFor();
    await assertPopoverInViewport(page, '窄窗已有对话-收起模型列表(深色)');
    await page.screenshot({ path: 'build/model-popover-narrow.png', scale: 'css' });
    await pop.getByRole('button', { name: '切换模型' }).click();
    await page.waitForTimeout(80);
    await assertPopoverInViewport(page, '窄窗已有对话-展开模型列表(深色)');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached' });
    assert.deepEqual(await composerRect(page), threadNarrowBefore, '窄窗已有对话操作模型浮层后输入框不得位移');
    await page.setViewportSize({ width: 1220, height: 810 });
    if (!wasDark) {
      await page.getByTitle('浅色外观').click();
      await page.locator('html.dark').waitFor({ state: 'detached' });
    }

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

    // 会话 A 记住了模型 Pro；思考强度发送后复位为关闭
    assert.equal(await picker.getAttribute('data-model'), 'deepseek-v4-pro');
    assert.equal(await picker.getAttribute('data-effort'), 'off');

    // 2. A 会话运行中（Flash + low）切换 B 会话发送 Pro + high，验证请求隔离与排队独立选模
    await configurePicker(page, picker, { model: 'deepseek-flash', effort: 'low' });
    await app.evaluate(() => { globalThis.m2Requests = []; globalThis.m2Hold = true; });
    await input.fill('会话A运行中任务');
    await input.press('Enter');
    await page.getByText('模型回复(deepseek-flash/low)').waitFor();

    // 运行中主框统一控件禁用并如实显示本轮固定值
    assert.ok(await picker.isDisabled());
    assert.equal(await picker.getAttribute('data-model'), 'deepseek-flash');
    assert.equal(await picker.getAttribute('data-effort'), 'low');

    // 排队消息通过同一统一控件单独选择 Pro + max
    await input.fill('会话A排队Pro消息');
    await page.getByTitle('本轮成功后自动发送').click();
    const qCard = page.locator('.queue-card');
    await qCard.waitFor();
    const qPicker = qCard.locator('.model-picker-trigger');
    // 窄窗下排队卡片打开与展开模型列表同样核验四边边界及输入框零位移
    await page.setViewportSize({ width: 600, height: 480 });
    await page.waitForTimeout(80);
    const qNarrowBefore = await composerRect(page);
    await qPicker.click();
    await pop.waitFor();
    await assertPopoverInViewport(page, '窄窗排队卡片-收起模型列表');
    await pop.getByRole('button', { name: '切换模型' }).click();
    await page.waitForTimeout(80);
    await assertPopoverInViewport(page, '窄窗排队卡片-展开模型列表');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached' });
    assert.deepEqual(await composerRect(page), qNarrowBefore, '窄窗排队卡片操作模型浮层后输入框不得位移');
    await page.setViewportSize({ width: 1220, height: 810 });
    await page.waitForTimeout(60);
    await configurePicker(page, qPicker, { model: 'deepseek-v4-pro', effort: 'max' });
    assert.equal(await qPicker.getAttribute('data-model'), 'deepseek-v4-pro');
    assert.equal(await qPicker.getAttribute('data-effort'), 'max');

    // 切到新会话 B 选择 Pro + high 发送（不阻塞且不污染会话 A）
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    assert.equal(await picker.getAttribute('data-model'), 'deepseek-flash');
    await configurePicker(page, picker, { model: 'deepseek-v4-pro', effort: 'high' });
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

    // 3. Issue #6: 根据 /models effort.supported_levels 动态限制滑块档位，不静默替换用户选择；排队消息在发送前同样校验
    await app.evaluate(() => {
      globalThis.m2Requests = [];
      globalThis.m2Hold = true;
      globalThis.m2Finish = undefined;
    });
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await configurePicker(page, picker, { model: 'deepseek-flash', effort: 'low' });
    await input.fill('队列校验前置任务');
    await input.press('Enter');
    await page.getByText('模型回复(deepseek-flash/low)').waitFor();

    // 排队一条 Flash + max 消息，随后在运行期间 /models 刷新为 Flash 仅支持 low/high
    await input.fill('队列不支持档位消息');
    await page.getByTitle('本轮成功后自动发送').click();
    const qEffCard = page.locator('.queue-card');
    await qEffCard.waitFor();
    await configurePicker(page, qEffCard.locator('.model-picker-trigger'), { model: 'deepseek-flash', effort: 'max' });

    await app.evaluate(() => {
      globalThis.m2Models = [
        { id: 'deepseek-flash', name: 'DeepSeek Flash', input_modalities: ['text', 'image'], effort: { supported_levels: ['low', 'high'] } },
        { id: 'deepseek-v4-pro', name: 'DeepSeek Pro', input_modalities: ['text'], effort: { supported_levels: ['low', 'high', 'max'] } },
      ];
    });
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settingsEff = page.getByRole('dialog', { name: '设置' });
    await settingsEff.getByRole('button', { name: '模型', exact: true }).click();
    await settingsEff.getByRole('button', { name: '刷新余额', exact: true }).click();
    await settingsEff.getByText('已刷新 DeepSeek 模型与余额状态。').waitFor();
    await page.getByTitle('关闭设置').click();

    // 结束前置任务：排队消息应转为「已保留待发」并明确提示不支持「最高」思考强度，不得自动外发或静默降级
    await app.evaluate(() => { globalThis.m2Hold = false; globalThis.m2Finish?.(); });
    await page.getByText('模型回复(deepseek-flash/low)。').waitFor();
    await qEffCard.getByText('已保留待发').waitFor();
    await qEffCard.getByText(/DeepSeek Flash 当前不支持「最高」思考强度/).waitFor();
    assert.equal(await qEffCard.locator('.model-picker-trigger').getAttribute('data-effort'), 'max', '排队消息转为保留态时不得静默改动用户思考强度');
    const queuedReqs = await app.evaluate(() => globalThis.m2Requests);
    assert.equal(queuedReqs.some((r) => r.userText.includes('队列不支持档位消息')), false, '不支持档位的排队消息不得发出');
    await qEffCard.getByRole('button', { name: '移除' }).click();

    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    // 在 Pro 上选中「最高」，再切回只支持 low/high 的 Flash -> 保留用户选择「最高」并明确提示不支持、禁止发送
    await configurePicker(page, picker, { model: 'deepseek-v4-pro', effort: 'max' });
    await configurePicker(page, picker, { model: 'deepseek-flash' });
    assert.equal(await picker.getAttribute('data-effort'), 'max', '切换模型时不得静默降级用户的思考强度选择');
    await input.fill('不支持的档位测试');
    await page.getByRole('alert').filter({ hasText: /DeepSeek Flash 当前不支持「最高」思考强度/ }).waitFor();
    assert.ok(await page.getByTitle('发送消息 (Enter)').isDisabled());
    // 打开面板可见「最高」档位已禁用且标明不支持，手动改选「高」后立即恢复可发送
    await picker.click();
    await pop.waitFor();
    assert.ok(await pop.getByRole('radio', { name: '最高', exact: true }).isDisabled());
    await pop.getByRole('radio', { name: '高', exact: true }).click();
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached' });
    assert.ok(!await page.getByTitle('发送消息 (Enter)').isDisabled());
    await input.fill('');

    // 4. 模型不可用时不静默替换：刷新账户只返回 Flash -> 选 Pro 提示不可用且保留输入
    await app.evaluate(() => {
      globalThis.m2Models = [{ id: 'deepseek-flash', name: 'DeepSeek Flash', input_modalities: ['text', 'image'], effort: { supported_levels: ['low', 'high', 'max'] } }];
    });
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '设置' });
    await settings.getByRole('button', { name: '模型', exact: true }).click();
    await settings.getByRole('button', { name: '刷新余额', exact: true }).click();
    await settings.getByText('已刷新 DeepSeek 模型与余额状态。').waitFor();
    await page.getByTitle('关闭设置').click();

    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await configurePicker(page, picker, { model: 'deepseek-v4-pro' });
    await input.fill('不可用模型保留草稿');
    await page.getByRole('alert').filter({ hasText: /DeepSeek Pro 当前不可用/ }).waitFor();
    assert.ok(await page.getByTitle('发送消息 (Enter)').isDisabled());
    assert.equal(await input.textContent(), '不可用模型保留草稿');

    // 恢复可用模型，避免影响后续测试
    await app.evaluate(() => {
      globalThis.m2Models = [
        { id: 'deepseek-flash', name: 'DeepSeek Flash', input_modalities: ['text', 'image'], effort: { supported_levels: ['low', 'high', 'max'] } },
        { id: 'deepseek-v4-pro', name: 'DeepSeek Pro', input_modalities: ['text'], effort: { supported_levels: ['low', 'high', 'max'] } },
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
