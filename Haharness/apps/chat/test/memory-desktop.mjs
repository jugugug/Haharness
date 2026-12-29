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

  // 清空已有简介、按需记忆与指令，确保干净起点
  await page.evaluate(async () => {
    let s = await window.chat.notebook();
    if (s.about || s.notes.length) s = await window.chat.change(s.revision, { type: 'clear', scope: 'all' });
    if (s.instructions) s = await window.chat.change(s.revision, { type: 'instructions', instructions: '' });
    if (!s.enabled) s = await window.chat.change(s.revision, { type: 'options', key: 'enabled', value: true });
    if (!s.learn) s = await window.chat.change(s.revision, { type: 'options', key: 'learn', value: true });
    if (s.history) s = await window.chat.change(s.revision, { type: 'options', key: 'history', value: false });
  });
  await setDark(false);
  await page.setViewportSize({ width: 1220, height: 810 });

  // 在主进程安装自包含的模拟响应处理器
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
        if (userText.includes('以后叫我小竹，我正在开发星舟应用，负责产品设计与方向决策。平时重视简洁自然的产品体验，喜欢直接有独立判断的回答。请记住，项目代号是云帆。') && last.role === 'user') {
          const tool_calls = [
            {
              index: 0, id: 'm2-about', type: 'function',
              function: {
                name: 'memory_update_about',
                arguments: JSON.stringify({
                  text: '用户希望被称为小竹，正在开发星舟应用，主要负责产品设计与方向决策。\n\n用户重视简洁自然的产品体验，喜欢直接、有独立判断的交流方式。',
                  quote: '以后叫我小竹，我正在开发星舟应用，负责产品设计与方向决策。平时重视简洁自然的产品体验，喜欢直接有独立判断的回答',
                }),
              },
            },
            {
              index: 1, id: 'm2-proj', type: 'function',
              function: {
                name: 'memory_save',
                arguments: JSON.stringify({
                  text: '项目代号：云帆',
                  quote: '请记住，项目代号是云帆',
                  category: 'project',
                }),
              },
            },
          ];
          return new Response('data: ' + JSON.stringify({ model: 'offline', choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
        }
        if (userText.includes('我最近正在学习日语') && last.role === 'user') {
          const tool_calls = [{
            index: 0, id: 'm2-jp', type: 'function',
            function: {
              name: 'memory_update_about',
              arguments: JSON.stringify({
                text: '用户希望被称为小竹，目前担任产品经理，不喜欢喝咖啡，正在开发星舟应用。\n\n用户重视简洁自然的产品体验，喜欢直接、有独立判断的交流方式，近期正在学习日语。',
              }),
            },
          }];
          return new Response('data: ' + JSON.stringify({ model: 'offline', choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
        }
        if (userText.includes('我已经转行做产品架构师了，现在也开始喜欢喝咖啡了') && last.role === 'user') {
          const tool_calls = [{
            index: 0, id: 'm3-evolve', type: 'function',
            function: {
              name: 'memory_update_about',
              arguments: JSON.stringify({
                text: '用户希望被称为小竹，目前担任产品架构师，喜欢喝咖啡，正在开发星舟应用。\n\n用户重视简洁自然的产品体验，喜欢直接、有独立判断的交流方式，近期正在学习日语。',
              }),
            },
          }];
          return new Response('data: ' + JSON.stringify({ model: 'offline', choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
        }
        if (userText.includes('我平时喜欢喝乌龙茶') && last.role === 'user') {
          const tool_calls = [{
            index: 0, id: 'm3-tea', type: 'function',
            function: {
              name: 'memory_save',
              arguments: JSON.stringify({ text: '平时喜欢喝乌龙茶', category: 'other' }),
            },
          }];
          return new Response('data: ' + JSON.stringify({ model: 'offline', choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
        }
        if (userText.includes('请把我的职业方向更新成产品架构师') && last.role === 'user') {
          const tool_calls = [{
            index: 0, id: 'm3-arch', type: 'function',
            function: {
              name: 'memory_update_about',
              arguments: JSON.stringify({
                text: '用户希望被称为小竹，目前是产品架构师，长期负责产品设计与交互体验。',
              }),
            },
          }];
          return new Response('data: ' + JSON.stringify({ model: 'offline', choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
        }
        if (userText.includes('请把星舟那条记忆删掉') && last.role === 'user') {
          const tool_calls = [{
            index: 0, id: 'm3-find', type: 'function',
            function: { name: 'memory_search', arguments: JSON.stringify({ query: '云帆' }) },
          }];
          return new Response('data: ' + JSON.stringify({ model: 'offline', choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
        }
        if (userText.includes('请把星舟那条记忆删掉') && last.role === 'tool' && last.tool_call_id === 'm3-find') {
          const found = JSON.parse(last.content)?.data?.items?.[0]?.ref;
          const tool_calls = found ? [{
            index: 0, id: 'm3-del', type: 'function',
            function: { name: 'memory_forget', arguments: JSON.stringify({ ref: found }) },
          }] : [];
          if (tool_calls.length) {
            return new Response('data: ' + JSON.stringify({ model: 'offline', choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
          }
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

  // 1. 新用户空状态检查 + 截图 1（空状态）
  await settingsBtn().click();
  await dialog().waitFor();
  await dialog().locator('.about-empty').waitFor();
  assert.equal(await tab('个性化').getAttribute('aria-pressed'), 'true');
  assert.equal(await dialog().locator('.settings-section').count(), 2, '个性化页应只保留关于你和自定义指令两个区域');
  assert.equal(await dialog().locator('.instruction-preview').count(), 0, '不应再有面向开发者的生效预览块');
  assert.equal(await dialog().locator('.note, .note-evidence, .tag-warn').count(), 0);
  await page.screenshot({ path: 'build/mem2-about-empty-light.png', scale: 'css' });
  await closeSettings().click();

  // 2. 聊天中 AI 维护连贯「关于你」简介 + 保存具体项目代号至按需「记忆」
  if (await page.locator('.voice-panel').count() > 0) {
    await page.getByTitle('语音输入').click();
    await page.locator('.voice-panel').waitFor({ state: 'detached' });
  }
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input().fill('以后叫我小竹，我正在开发星舟应用，负责产品设计与方向决策。平时重视简洁自然的产品体验，喜欢直接有独立判断的回答。请记住，项目代号是云帆。');
  await input().press('Enter');
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();

  // CHAT-018: AI 更新记忆后不在 Chat 中显示通知、徽标或替代提示，设置内仍可完整查看与管理
  assert.equal(await page.locator('.memory-event, .memory-info').count(), 0);
  await settingsBtn().click();
  await dialog().waitFor();
  assert.equal(await tab('个性化').getAttribute('aria-pressed'), 'true');

  // 验证「关于你」简洁展示完整可读简介，不含条数/分类/来源/依据/容量参数
  const bio = dialog().locator('.about-bio');
  await bio.waitFor();
  assert.equal(await bio.locator('p').count(), 2);
  assert.match(await bio.innerText(), /小竹[\s\S]*星舟应用[\s\S]*简洁自然的产品体验/);
  assert.doesNotMatch(await dialog().locator('.settings-section').first().innerText(), /关于你\s*·|手动维护|助手整理|依据：|6,800|称呼|云帆/);

  // 填写并保存自定义指令，截图 2（有内容状态）
  const custom = dialog().getByLabel('自定义指令', { exact: true });
  await custom.fill('默认先给结论，回答直接、保持简洁中文。');
  await dialog().getByRole('button', { name: '保存指令', exact: true }).click();
  await dialog().locator('.instruction-actions .save:disabled').waitFor();
  await page.screenshot({ path: 'build/mem2-about-filled-light.png', scale: 'css' });

  // 3. 点击「编辑」进入全文编辑状态，截图 3（编辑状态），修改职业为「产品经理」并填写「不喜欢喝咖啡」后保存
  await dialog().getByRole('button', { name: '编辑', exact: true }).click();
  const aboutEditor = dialog().getByLabel('关于你', { exact: true });
  await aboutEditor.waitFor();
  await aboutEditor.fill('用户希望被称为小竹，目前担任产品经理，不喜欢喝咖啡，正在开发星舟应用。\n\n用户重视简洁自然的产品体验，喜欢直接、有独立判断的交流方式。');
  await page.screenshot({ path: 'build/mem2-about-edit-light.png', scale: 'css' });
  await dialog().locator('.about-editor').getByRole('button', { name: '保存', exact: true }).click();
  await dialog().locator('.about-bio', { hasText: /产品经理/ }).waitFor();

  // 检查「记忆」页仅保留按需记忆（不含关于你内容，且不展示常驻分类/维护方式/原话依据）
  await tab('记忆').click();
  await dialog().getByText('项目代号：云帆', { exact: true }).waitFor();
  assert.equal(await dialog().locator('.note').count(), 1);
  assert.equal(await dialog().locator('.note-meta, .note-evidence').count(), 0);
  assert.equal(await dialog().getByText(/产品经理/).count(), 0);
  // 编辑时不要求选择分类且必须保留原 category
  await dialog().getByTitle('编辑记忆').click();
  assert.equal(await dialog().getByLabel('记忆类型').count(), 0);
  await dialog().getByLabel('记忆内容').fill('项目代号：云帆（v1）');
  await dialog().getByRole('button', { name: '保存', exact: true }).click();
  await dialog().getByText('项目代号：云帆（v1）', { exact: true }).waitFor();
  const preservedCat = await page.evaluate(async () => (await window.chat.notebook()).notes.find((n) => n.text.includes('云帆'))?.category);
  assert.equal(preservedCat, 'project', '编辑按需记忆不得丢失原类别');
  await dialog().getByTitle('编辑记忆').click();
  await dialog().getByLabel('记忆内容').fill('项目代号：云帆');
  await dialog().getByRole('button', { name: '保存', exact: true }).click();
  await dialog().getByText('项目代号：云帆', { exact: true }).waitFor();
  await closeSettings().click();

  // 4. 开启自动了解时，用户与 AI 共同维护简介：先补充「学习日语」，再直接更新手填的职业与咖啡偏好（均无需弹窗确认）
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input().fill('我最近正在学习日语。');
  await input().press('Enter');
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();

  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input().fill('我已经转行做产品架构师了，现在也开始喜欢喝咖啡了。');
  await input().press('Enter');
  await page.locator('.markdown strong').waitFor();
  assert.equal(await page.locator('.approval').count(), 0, '开启自动了解时更新手填职业与偏好无需弹窗确认');
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  const evolvedBio = await page.evaluate(async () => (await window.chat.notebook()).about);
  assert.match(evolvedBio, /产品架构师[\s\S]*喜欢喝咖啡[\s\S]*学习日语/);
  assert.doesNotMatch(evolvedBio, /产品经理|不喜欢喝咖啡/);

  // 5. 新开无关会话检查实际模型请求：只提供单份自然「关于用户」简介，无 JSON 元数据，无按需项目代号
  await app.evaluate(() => { globalThis.mem3Requests = []; });
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input().fill('周末推荐一本轻松读物');
  await input().press('Enter');
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  const req1 = await app.evaluate(() => globalThis.mem3Requests.at(-1));
  const sys1 = req1.messages[0].content;
  const user1 = req1.messages[1].content;
  assert.match(sys1, /默认先给结论，回答直接、保持简洁中文/);
  assert.doesNotMatch(sys1, /星舟应用|产品架构师/);
  assert.match(user1, /关于用户\n\n用户希望被称为小竹，目前担任产品架构师，喜欢喝咖啡，正在开发星舟应用。\n\n用户重视简洁自然的产品体验，喜欢直接、有独立判断的交流方式，近期正在学习日语。/);
  assert.doesNotMatch(user1, /"来源"|"类型"|"维护方式"|云帆/);

  // 6. 深色模式常规 + 600x480 窄窗无横向溢出检查 + 截图 4（深色模式）
  await setDark(true);
  await settingsBtn().click();
  await dialog().locator('.about-bio', { hasText: /学习日语/ }).waitFor();
  await page.screenshot({ path: 'build/mem2-about-dark.png', scale: 'css' });
  await page.setViewportSize({ width: 600, height: 480 });
  const noOverflow = await dialog().locator('.settings-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  assert.ok(noOverflow, '窄窗下个性化设置页不应横向溢出');
  await page.screenshot({ path: 'build/mem2-about-narrow-dark.png', scale: 'css' });
  await closeSettings().click();
  await page.setViewportSize({ width: 1220, height: 810 });
  await setDark(false);
  await settingsBtn().click();
  await dialog().locator('.about-bio').waitFor();

  // 7. 并发修改冲突体验：后台变更简介后保存提示冲突，刷新后保留未保存草稿并成功保存
  await dialog().getByRole('button', { name: '编辑', exact: true }).click();
  await dialog().getByLabel('关于你', { exact: true }).fill('用户希望被称为小竹，目前担任产品经理，正在开发星舟应用。\n\n近期关注交互细节与日语学习。');
  await page.evaluate(async () => {
    const s = await window.chat.notebook();
    await window.chat.change(s.revision, { type: 'save', section: 'memory', category: 'other', text: '并发新增按需记忆' });
  });
  await dialog().locator('.about-editor').getByRole('button', { name: '保存', exact: true }).click();
  await dialog().locator('.settings-alert').getByText(/对话已更新了个人资料或记忆/).waitFor();
  await dialog().getByRole('button', { name: /刷新最新内容/ }).click();
  assert.match(await dialog().getByLabel('关于你', { exact: true }).inputValue(), /关注交互细节与日语学习/);
  await dialog().locator('.about-editor').getByRole('button', { name: '保存', exact: true }).click();
  await dialog().locator('.settings-alert').waitFor({ state: 'detached' });
  await dialog().locator('.about-bio', { hasText: /关注交互细节与日语学习/ }).waitFor();

  // 8. 清空简介确认影响范围：不影响自定义指令和按需记忆
  await dialog().getByRole('button', { name: '清空简介', exact: true }).click();
  await dialog().getByText(/仅清空「关于你」简介？不影响自定义指令、按需记忆和原始对话/).waitFor();
  await dialog().getByRole('button', { name: '确认清空', exact: true }).click();
  await dialog().locator('.about-empty').waitFor();
  assert.equal(await dialog().getByLabel('自定义指令', { exact: true }).inputValue(), '默认先给结论，回答直接、保持简洁中文。');
  await tab('记忆').click();
  assert.equal(await dialog().locator('.note').count(), 2);

  // 9. 长简介与三个开关独立边界 + 重启持久化验证
  await tab('个性化').click();
  await dialog().getByRole('button', { name: /填写简介/ }).click();
  const longBio = '用户希望被称为小竹，长期负责产品设计与交互体验。\n\n' + '长期关注的交互细节与设计原则。'.repeat(120);
  await dialog().getByLabel('关于你', { exact: true }).fill(longBio);
  await dialog().locator('.about-editor').getByRole('button', { name: '保存', exact: true }).click();
  await dialog().locator('.about-bio', { hasText: /长期负责产品设计/ }).waitFor();

  // 关闭个人记忆开关：个性化页提示已关闭，实际请求不发简介且隐藏全部 memory_* 工具，保留自定义指令
  await tab('记忆').click();
  await dialog().getByRole('switch', { name: '使用个人记忆' }).click();
  await tab('个性化').click();
  await dialog().locator('.settings-banner').getByText(/个人记忆当前已关闭/).waitFor();
  await closeSettings().click();

  await app.evaluate(() => { globalThis.mem3Requests = []; });
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input().fill('我是谁？');
  await input().press('Enter');
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  const offReq = await app.evaluate(() => globalThis.mem3Requests.at(-1));
  assert.doesNotMatch(JSON.stringify(offReq.messages), /小竹|长期负责产品设计/);
  assert.match(JSON.stringify(offReq.messages), /默认先给结论/);
  assert.ok(!offReq.tools.some((t) => t.startsWith('memory_')), '关闭个人记忆后不得开放 memory 工具');

  // 重新开启个人记忆，关闭自动了解：普通陈述不得自动落库（弹窗拒绝不写），自然表达经确认框核对后写入，把字句删单条进入确认框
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
  const writeCard = page.getByRole('region', { name: '记忆变更确认' });
  await writeCard.waitFor();
  assert.match(await writeCard.innerText(), /允许保存这条个人记忆吗？[\s\S]*平时喜欢喝乌龙茶/);
  await writeCard.getByRole('button', { name: '拒绝', exact: true }).click();
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  const afterRejectState = await page.evaluate(() => window.chat.notebook());
  assert.ok(!afterRejectState.notes.some((n) => n.text.includes('乌龙茶')), '关闭自动了解时拒绝确认不得写入记忆');

  // 明确自然表达更新职业（含礼貌词「请把」且省略 quote）-> 经确认框更新成功
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input().fill('另外正式同步一下，请把我的职业方向更新成产品架构师。');
  await input().press('Enter');
  await writeCard.waitFor();
  assert.match(await writeCard.innerText(), /允许更新「关于你」简介吗？[\s\S]*产品架构师/);
  await writeCard.getByRole('button', { name: '允许本次更新', exact: true }).click();
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  const afterApproveBio = await page.evaluate(async () => (await window.chat.notebook()).about);
  assert.match(afterApproveBio, /产品架构师/);

  // 把字句单条遗忘进入已有删除确认框并仅删除展示的那一条
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input().fill('请把星舟那条记忆删掉');
  await input().press('Enter');
  const delCard = page.locator('.approval', { hasText: '允许删除这条个人记忆吗？' });
  await delCard.waitFor();
  assert.match(await delCard.innerText(), /项目代号：云帆/);
  await delCard.getByRole('button', { name: '允许本次删除', exact: true }).click();
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  const afterDelNotes = await page.evaluate(async () => (await window.chat.notebook()).notes);
  assert.ok(!afterDelNotes.some((n) => n.text.includes('云帆')));
  assert.ok(afterDelNotes.some((n) => n.text.includes('并发新增按需记忆')));

  // 重启应用后验证更新后的简介、自定义指令、按需记忆与开关持久化一致
  const next = await restart();
  page = next.page;
  app = next.app;
  await installHook(app);
  await settingsBtn().click();
  await dialog().locator('.about-bio', { hasText: /产品架构师/ }).waitFor();
  assert.equal(await dialog().getByLabel('自定义指令', { exact: true }).inputValue(), '默认先给结论，回答直接、保持简洁中文。');
  await tab('记忆').click();
  assert.equal(await dialog().getByRole('switch', { name: '使用个人记忆' }).getAttribute('aria-checked'), 'true');
  assert.equal(await dialog().getByRole('switch', { name: '自动了解你' }).getAttribute('aria-checked'), 'false');
  await closeSettings().click();

  // 清理测试状态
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
