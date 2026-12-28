import assert from 'node:assert/strict';

export async function checkMemory3Desktop(page, app, restart) {
  const settingsBtn = () => page.getByRole('button', { name: '设置', exact: true });
  const closeSettings = () => page.getByTitle('关闭设置');
  const dialog = () => page.getByRole('dialog', { name: '设置' });
  const tab = (name) => dialog().locator('nav').getByRole('button', { name, exact: true });
  const input = () => page.getByLabel('消息', { exact: true });

  const setDark = async (dark) => {
    const isDark = await page.locator('html.dark').count() > 0;
    if (isDark !== dark) {
      await page.getByTitle(dark ? '深色外观' : '浅色外观').click();
      await page.locator('html.dark').waitFor({ state: dark ? 'attached' : 'detached' });
    }
  };

  // 清空已有记忆与指令，确保干净起点
  await page.evaluate(async () => {
    let s = await window.chat.notebook();
    if (s.notes.length) s = await window.chat.change(s.revision, { type: 'clear', scope: 'all' });
    if (s.instructions) s = await window.chat.change(s.revision, { type: 'instructions', instructions: '' });
    if (!s.enabled) s = await window.chat.change(s.revision, { type: 'options', key: 'enabled', value: true });
    if (!s.learn) s = await window.chat.change(s.revision, { type: 'options', key: 'learn', value: true });
    if (s.history) s = await window.chat.change(s.revision, { type: 'options', key: 'history', value: false });
  });
  await setDark(false);
  await page.setViewportSize({ width: 1220, height: 810 });

  // 在主进程安装自包含的模拟响应处理器（与 model/vision/media/stage5 保持一致，不依赖前置测试的 fetch 状态）
  const installHook = async (currentApp) => {
    await currentApp.evaluate(() => {
      globalThis.mem3Requests = [];
      globalThis.mem3OriginalFetch = globalThis.fetch;
      globalThis.fetch = async (reqUrl, { body, signal } = {}) => {
        const target = String(reqUrl);
        if (target.endsWith('/models')) {
          return Response.json({
            object: 'list',
            data: [
              { id: 'deepseek-flash', name: 'DeepSeek Flash', input_modalities: ['text', 'image'], effort: { supported_levels: ['low', 'high', 'max'] } },
              { id: 'deepseek-v4-pro', name: 'DeepSeek Pro', input_modalities: ['text'], effort: { supported_levels: ['low', 'high', 'max'] } },
            ],
          });
        }
        const { messages, tools } = JSON.parse(body);
        globalThis.mem3Requests.push({
          messages: messages.map((m) => ({ role: m.role, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) })),
          tools: (tools ?? []).map((t) => t.function?.name).filter(Boolean),
        });
        const last = messages.at(-1);
        const userText = messages.findLast((m) => m.role === 'user')?.content?.toString() ?? '';
        if (userText.includes('以后叫我小竹，我负责星舟项目的产品设计。请记住，项目代号是云帆。') && last.role === 'user') {
          const tool_calls = [
            {
              index: 0, id: 'm3-1', type: 'function',
              function: { name: 'memory_save', arguments: JSON.stringify({ text: '小竹', quote: '以后叫我小竹', category: 'nickname', section: 'about' }) },
            },
            {
              index: 1, id: 'm3-2', type: 'function',
              function: { name: 'memory_save', arguments: JSON.stringify({ text: '负责星舟项目的产品设计', quote: '我负责星舟项目的产品设计', category: 'identity', section: 'about' }) },
            },
            {
              index: 2, id: 'm3-3', type: 'function',
              function: { name: 'memory_save', arguments: JSON.stringify({ text: '星舟项目代号：云帆', quote: '我负责星舟项目的产品设计。请记住，项目代号是云帆', category: 'project', section: 'memory' }) },
            },
          ];
          return new Response('data: ' + JSON.stringify({ model: 'offline', choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
        }
        return new Response(new ReadableStream({
          start(controller) {
            const write = (content, finish_reason = null) => {
              controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ model: 'offline', choices: [{ delta: { content }, finish_reason }] }) + '\n\n'));
            };
            write('这是一个**流式回复**。');
            signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
            globalThis.finish = () => {
              write('\n\n第二段也已到达。', 'stop');
              controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
              controller.close();
            };
          },
        }));
      };
    });
  };
  await installHook(app);
  try {

  // 1. 聊天中保存 2 条「关于你」（精简+原话依据）与 1 条按需「记忆」
  if (await page.locator('.voice-panel').count() > 0) {
    await page.getByTitle('语音输入').click();
    await page.locator('.voice-panel').waitFor({ state: 'detached' });
  }
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input().fill('以后叫我小竹，我负责星舟项目的产品设计。请记住，项目代号是云帆。');
  await input().press('Enter');
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();

  // 检查底部记忆提示，点击「已保存到关于你」的「查看」直达「个性化」页
  const events = page.locator('.memory-event');
  assert.equal(await events.count(), 3);
  await events.first().getByText('查看', { exact: true }).click();
  await dialog().waitFor();
  assert.equal(await tab('个性化').getAttribute('aria-pressed'), 'true');
  await dialog().getByText('关于你 · 2').waitFor();
  await dialog().locator('.note-text', { hasText: /^小竹$/ }).waitFor();
  await dialog().locator('.note-text', { hasText: /^负责星舟项目的产品设计$/ }).waitFor();
  await dialog().getByText('依据：“以后叫我小竹”').waitFor();
  // 确认「关于你」条目的正文与依据中绝不包含按需项目代号（来源对话标题本身不受影响）
  assert.equal(await dialog().locator('.note-text, .note-evidence').filter({ hasText: /云帆/ }).count(), 0);

  // 点击来源按钮跳转回原消息并关闭设置
  await dialog().locator('.source').first().click();
  await dialog().waitFor({ state: 'detached' });
  await page.locator('article.highlight').waitFor();

  // 2. 打开设置检查「记忆」页：彻底去掉基础/按需筛选和编辑器选项，仅管理按需记忆
  await settingsBtn().click();
  await tab('记忆').click();
  assert.equal(await dialog().locator('.memory-filter').count(), 0, '记忆页不应再有基础/按需筛选器');
  await dialog().getByText('按需记忆 · 1').waitFor();
  await dialog().getByText('星舟项目代号：云帆', { exact: true }).waitFor();
  assert.equal(await dialog().getByText('小竹', { exact: true }).count(), 0, '记忆页不应混入关于你条目');
  await dialog().getByRole('button', { name: /添加记忆/ }).click();
  assert.equal(await dialog().locator('.usage-picker').count(), 0, '记忆编辑器不应再有基础/按需选项');
  await dialog().getByLabel('记忆内容').fill('设备：ThinkPad X1');
  await dialog().getByRole('button', { name: '保存', exact: true }).click();
  await dialog().getByText('按需记忆 · 2').waitFor();
  await page.screenshot({ path: 'build/mem3-memory-light.png', scale: 'css' });

  // 3. 切回「个性化」设置自定义指令、核对预览与实际请求 100% 一致
  await tab('个性化').click();
  const custom = dialog().getByLabel('自定义指令', { exact: true });
  await custom.fill('默认先给结论，保持简洁中文。');
  await dialog().getByRole('button', { name: '保存指令', exact: true }).click();
  await dialog().locator('.instruction-actions .save:disabled').waitFor();
  await dialog().locator('.instruction-preview summary').click();
  await dialog().locator('.preview-list').getByText('小竹').waitFor();
  await dialog().locator('.preview-list').getByText('负责星舟项目的产品设计').waitFor();
  await dialog().locator('.instruction-preview').getByText(/默认先给结论，保持简洁中文/).waitFor();
  await dialog().locator('.instruction-preview').getByText(/按需记忆库共有 2 条记录/).waitFor();
  assert.equal(await dialog().locator('.preview-list').getByText(/云帆|ThinkPad/).count(), 0);
  await page.screenshot({ path: 'build/mem3-personalize-light.png', scale: 'css' });

  // 编辑纠错关于你条目：修改后转为手动维护、原来源移除
  await dialog().locator('.note').filter({ has: page.locator('.note-text', { hasText: '负责星舟项目的产品设计' }) }).getByTitle('编辑关于你').click();
  await dialog().getByLabel('关于你内容').fill('资深产品架构师');
  await dialog().locator('.note-edit').getByRole('button', { name: '保存', exact: true }).click();
  await dialog().locator('.note-text', { hasText: /^资深产品架构师$/ }).waitFor();
  await dialog().locator('.note').filter({ has: page.locator('.note-text', { hasText: '资深产品架构师' }) }).getByText(/手动维护 · 不被自动覆盖/).waitFor();
  await closeSettings().click();

  // 新开对话发无关问题：核对模型实收内容与设置页预览完全一致
  await app.evaluate(() => { globalThis.mem3Requests = []; });
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input().fill('周末推荐一本轻松读物');
  await input().press('Enter');
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  const req1 = await app.evaluate(() => globalThis.mem3Requests.at(-1));
  const req1Text = JSON.stringify(req1.messages);
  assert.match(req1Text, /小竹/);
  assert.match(req1Text, /资深产品架构师/);
  assert.match(req1Text, /默认先给结论，保持简洁中文/);
  assert.doesNotMatch(req1Text, /云帆|ThinkPad|负责星舟项目的产品设计/);

  // 4. 设置与聊天并发修改冲突体验：不静默覆盖，提示并支持一键刷新后继续保存
  await settingsBtn().click();
  await dialog().getByLabel('自定义指令', { exact: true }).fill('优先用列表回答。');
  // 模拟打开设置期间对话后台写入了一条新记忆（推进 revision）
  await page.evaluate(async () => {
    const s = await window.chat.notebook();
    await window.chat.change(s.revision, { type: 'save', section: 'memory', category: 'other', text: '并发新增的按需记录' });
  });
  await dialog().getByRole('button', { name: '保存指令', exact: true }).click();
  await dialog().locator('.settings-alert').getByText(/对话已更新了个人资料或记忆/).waitFor();
  // 未保存草稿仍被保护，点击一键刷新同步最新 revision 后成功保存
  await dialog().getByRole('button', { name: /刷新最新内容/ }).click();
  assert.equal(await dialog().getByLabel('自定义指令', { exact: true }).inputValue(), '优先用列表回答。');
  await dialog().getByRole('button', { name: '保存指令', exact: true }).click();
  await dialog().locator('.settings-alert').waitFor({ state: 'detached' });

  // 5. 验证清空范围提示：清空按需记忆不影响关于你和自定义指令
  await tab('记忆').click();
  await dialog().getByText('按需记忆 · 3').waitFor();
  await dialog().getByRole('button', { name: '清空记忆', exact: true }).click();
  await dialog().getByText(/仅清空全部 3 条按需记忆？不影响「关于你」、自定义指令和原始对话/).waitFor();
  await dialog().getByRole('button', { name: '确认清空', exact: true }).click();
  await dialog().getByText('按需记忆 · 0').waitFor();
  await tab('个性化').click();
  await dialog().getByText('关于你 · 2').waitFor();
  assert.equal(await dialog().getByLabel('自定义指令', { exact: true }).inputValue(), '优先用列表回答。');

  // 6. 长资料（总字数 > 2000 且 > 6800 字节默认容量）完整保留不截断，预览提示超出默认容量且首选称呼优先
  await page.evaluate(async () => {
    let s = await window.chat.notebook();
    s = await window.chat.change(s.revision, { type: 'save', section: 'about', category: 'other', text: '长资料甲'.repeat(250) });
    s = await window.chat.change(s.revision, { type: 'save', section: 'about', category: 'other', text: '长资料乙'.repeat(250) });
    s = await window.chat.change(s.revision, { type: 'save', section: 'about', category: 'other', text: '长资料丙'.repeat(250) });
  });
  await closeSettings().click();
  await settingsBtn().click();
  await dialog().getByText('关于你 · 5').waitFor();
  await dialog().locator('.tag-warn').first().waitFor();
  // 超长旧背景默认 3 行收起以保持界面紧凑，支持点击展开完整原文（不截断）
  await dialog().getByRole('button', { name: /展开全文（1000 字）/ }).first().click();
  await dialog().getByRole('button', { name: '收起', exact: true }).first().click();
  await dialog().locator('.instruction-preview summary').click();
  await dialog().locator('.instruction-preview').getByText(/6,800 估算单位、初始校准 1\.0/).waitFor();
  await dialog().locator('.instruction-preview').getByText(/按默认估算另有 \d+ 条超出背景容量/).waitFor();
  await dialog().locator('.preview-list').getByText('小竹').waitFor();
  await page.screenshot({ path: 'build/mem3-long-preview-light.png', scale: 'css' });

  // 检查暗色常规与暗色 600x480 窄窗下无横向溢出、布局美观
  await closeSettings().click();
  await setDark(true);
  await settingsBtn().click();
  await dialog().getByText('关于你 · 5').waitFor();
  await page.screenshot({ path: 'build/mem3-personalize-dark.png', scale: 'css' });
  await page.setViewportSize({ width: 600, height: 480 });
  const noOverflow = await dialog().locator('.settings-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  assert.ok(noOverflow, '窄窗下个性化设置页不应横向溢出');
  await page.screenshot({ path: 'build/mem3-personalize-narrow-dark.png', scale: 'css' });
  await tab('记忆').click();
  const memNoOverflow = await dialog().locator('.settings-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  assert.ok(memNoOverflow, '窄窗下记忆设置页不应横向溢出');

  // 7. 分别关闭个人记忆与自动了解后的真实请求验证
  await dialog().getByRole('switch', { name: '使用个人记忆' }).click();
  await tab('个性化').click();
  await dialog().locator('.settings-banner').getByText(/个人记忆当前已关闭/).waitFor();
  await closeSettings().click();
  await page.setViewportSize({ width: 1220, height: 810 });
  await setDark(false);

  await app.evaluate(() => { globalThis.mem3Requests = []; });
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input().fill('我是谁？');
  await input().press('Enter');
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  const offReq = await app.evaluate(() => globalThis.mem3Requests.at(-1));
  assert.doesNotMatch(JSON.stringify(offReq.messages), /小竹|资深产品架构师/);
  assert.match(JSON.stringify(offReq.messages), /优先用列表回答/);
  assert.ok(!offReq.tools.some((t) => t.startsWith('memory_')), '关闭个人记忆后不得开放 memory 工具');

  // 重新开启个人记忆，关闭自动了解：新对话仍有关于你与自定义指令，但不开放 memory_save
  await settingsBtn().click();
  await dialog().locator('.settings-banner').getByRole('button', { name: '前往开启' }).click();
  await dialog().getByRole('switch', { name: '使用个人记忆' }).click();
  await dialog().getByRole('switch', { name: '自动了解你' }).click();
  await closeSettings().click();

  await app.evaluate(() => { globalThis.mem3Requests = []; });
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input().fill('我平时喜欢喝乌龙茶');
  await input().press('Enter');
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  const learnOffReq = await app.evaluate(() => globalThis.mem3Requests.at(-1));
  assert.match(JSON.stringify(learnOffReq.messages), /小竹/);
  assert.ok(!learnOffReq.tools.includes('memory_save'), '关闭自动了解后普通陈述不应开放 memory_save');

  // 8. 重启应用后验证关于你、自定义指令、长资料与开关持久化一致
  const next = await restart();
  page = next.page;
  app = next.app;
  await installHook(app);
  await settingsBtn().click();
  await dialog().getByText('关于你 · 5').waitFor();
  await dialog().locator('.note-text', { hasText: /^小竹$/ }).waitFor();
  await dialog().locator('.note-text', { hasText: /^资深产品架构师$/ }).waitFor();
  assert.equal(await dialog().getByLabel('自定义指令', { exact: true }).inputValue(), '优先用列表回答。');
  await tab('记忆').click();
  assert.equal(await dialog().getByRole('switch', { name: '使用个人记忆' }).getAttribute('aria-checked'), 'true');
  assert.equal(await dialog().getByRole('switch', { name: '自动了解你' }).getAttribute('aria-checked'), 'false');
  await closeSettings().click();

  // 清理测试创建的超长条目，保持后续测试状态干净
  await page.evaluate(async () => {
    let s = await window.chat.notebook();
    s = await window.chat.change(s.revision, { type: 'clear', scope: 'all' });
    s = await window.chat.change(s.revision, { type: 'instructions', instructions: '' });
    await window.chat.change(s.revision, { type: 'options', key: 'learn', value: true });
  });
  return { page, app };
  } finally {
    await app.evaluate(() => {
      if (globalThis.mem3OriginalFetch) {
        globalThis.fetch = globalThis.mem3OriginalFetch;
        delete globalThis.mem3OriginalFetch;
      }
    }).catch(() => {});
  }
}
