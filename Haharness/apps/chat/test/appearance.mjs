import assert from 'node:assert/strict';
import { report } from './fixtures.mjs';

const positions = (page) => page.locator('.brand, .identity button, .bar .title, .bar .theme').evaluateAll(
  (nodes) => nodes.map((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return [x, y, width, height];
  }));

export async function checkLayout(page) {
  assert.equal(await page.locator('.prompts, footer').count(), 0);
  assert.doesNotMatch(await page.locator('.start').innerText(), /辅助写作|编写代码|头脑风暴/);
  const bar = await positions(page);
  assert.equal(bar.length, 4);
  assert.match(await page.locator('.brand').evaluate((el) => getComputedStyle(el).fontFamily), /^Consolas/);
  assert.match(await page.locator('aside').evaluate((el) => getComputedStyle(el).fontFamily), /^"?Noto Sans SC/);
  const tools = await page.locator('.tools').evaluate((el) =>
    [...el.querySelectorAll('button, select')].map((b) => ({
      name: b.classList.contains('model-picker-trigger')
        ? b.getAttribute('aria-label')
        : (b.textContent || b.title),
      x: b.getBoundingClientRect().left,
    })));
  assert.deepEqual(tools.map((b) => b.name), ['添加文件或提及', '语音输入', '联网', '模型与思考设置', '发送消息 (Enter)']);
  assert.ok(tools.every((b, i) => !i || b.x > tools[i - 1].x));
  assert.ok(tools[2].x - tools[1].x > 160);

  const divider = page.getByRole('separator');
  await page.bringToFront();
  await divider.hover({ position: { x: 4, y: 200 } });
  await page.mouse.down();
  await page.mouse.move(320, 200, { steps: 6 });
  await page.mouse.move(320, 200);
  await page.locator('[role="separator"][aria-valuenow="320"]').waitFor();
  await page.mouse.up();
  assert.equal(await divider.getAttribute('aria-valuenow'), '320');
  await divider.press('ArrowLeft');
  assert.equal(await divider.getAttribute('aria-valuenow'), '308');
  await divider.press('ArrowRight');
  assert.deepEqual(await positions(page), bar);
  await page.getByTitle('隐藏侧栏', { exact: false }).click();
  await page.locator('aside').waitFor({ state: 'detached' });
  assert.deepEqual(await positions(page), bar);
  await page.getByTitle('显示侧栏', { exact: false }).click();
  assert.equal(await divider.getAttribute('aria-valuenow'), '320');
  assert.deepEqual(await positions(page), bar);

  const initial = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const draft = page.getByLabel('消息', { exact: true });
  const text = '窄窗草稿，换行不应挡住工具栏。'.repeat(20);
  await draft.fill(text);
  await page.setViewportSize({ width: 761, height: 480 });
  await page.locator('.tools .model-picker-trigger').waitFor({ state: 'visible' });
  assert.ok(await draft.evaluate((e) => e.clientHeight > 40));
  assert.ok(await page.locator('.tools').evaluate((el) =>
    el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight));
  await page.setViewportSize({ width: 600, height: 480 });
  await page.locator('aside').waitFor({ state: 'detached' });
  const narrowBar = await positions(page);
  const paper = await page.locator('main').boundingBox();
  await page.keyboard.press('Control+k');
  await page.locator('aside input:focus').waitFor();
  assert.deepEqual(await positions(page), narrowBar);
  assert.deepEqual(await page.locator('main').boundingBox(), paper);
  await page.getByLabel('搜索对话').fill('搜索词');
  await page.keyboard.press('Escape');
  assert.equal(await page.getByLabel('搜索对话').inputValue(), '');
  await page.screenshot({ path: 'build/desktop-drawer.png', scale: 'css' });
  await page.keyboard.press('Escape');
  await page.locator('aside').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+b');
  await page.locator('aside .side-options').click();
  await page.getByTitle('关闭设置').click();
  assert.equal(await page.locator('main[inert]').count(), 0);
  assert.equal(await draft.textContent(), text);
  await draft.fill('');
  await page.setViewportSize(initial);
  assert.equal(await divider.getAttribute('aria-valuenow'), '320');
  assert.deepEqual(await positions(page), bar);
}

export async function checkPreferences(page) {
  const settings = page.getByRole('dialog', { name: '设置' });
  const nav = settings.locator('nav');
  const before = await nav.boundingBox();
  const tab = (name) => nav.getByRole('button', { name, exact: true });
  await tab('通用').click();
  const toggle = settings.getByRole('switch', { name: '深色外观' });
  await toggle.click();
  await page.locator('html.dark').waitFor();
  assert.deepEqual(await nav.boundingBox(), before);
  await page.screenshot({ path: 'build/desktop-general-dark.png', scale: 'css' });
  await tab('记忆').click();
  await settings.getByRole('switch', { name: '参考历史对话' }).waitFor();
  assert.equal(await settings.getByRole('switch', { name: '参考历史对话' }).getAttribute('aria-checked'), 'false');
  assert.deepEqual(await nav.boundingBox(), before);
  await page.screenshot({ path: 'build/desktop-memory-empty-dark.png', scale: 'css' });
  await tab('通用').click();
  await toggle.click();
  await page.locator('html.dark').waitFor({ state: 'detached' });
  await tab('个性化').click();
  assert.deepEqual(await nav.boundingBox(), before);
}

// 长回复仍在生成时，唯一主框可直接追加或显式排队，窄窗和长草稿均保持可操作。
export async function checkWhileWriting(page, app) {
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await app.evaluate(() => { globalThis.rich = '## 长文示例\n\n' + '正在撰写段落。\n\n'.repeat(48) + '## 结束语'; });
  const input = page.getByLabel('消息', { exact: true });
  await input.fill('写一篇长文');
  await input.press('Enter');
  await page.getByRole('heading', { name: '长文示例' }).waitFor();
  await page.setViewportSize({ width: 761, height: 480 });
  // 运行中空框为停止方块，无旧版运行栏或第二输入框
  assert.equal(await page.locator('.run-bar').count(), 0);
  assert.equal(await page.getByTitle('停止生成').count(), 1);
  // 附带文件并输入长草稿，右下角切换为追加箭头
  await page.locator('input[type=file]').setInputFiles([
    { name: '下一轮的资料.txt', mimeType: 'text/plain', buffer: Buffer.from('请在下一轮使用') },
  ]);
  await page.getByLabel('仅本轮使用').waitFor();
  const draft = '下一轮的长草稿。'.repeat(60);
  await input.fill(draft);
  await page.getByTitle('追加到当前任务 (Enter)').waitFor();
  await page.waitForFunction(() => {
    const viewport = document.querySelector('.viewport');
    return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 2;
  });
  for (const width of [761, 600]) {
    await page.setViewportSize({ width, height: 480 });
    await page.locator('aside').waitFor({ state: width === 600 ? 'detached' : 'visible' });
    await page.screenshot({ path: 'build/desktop-writing-' + width + '.png', scale: 'css' });
    assert.equal(await input.textContent(), draft);
    assert.ok(await input.evaluate((el) => el.clientHeight % 20 === 0));
    assert.ok(await page.locator('.draft-info').evaluate((el) =>
      el.querySelector('.material').getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1));
    assert.ok(await page.locator('.tools, .draft-info').evaluateAll((nodes) =>
      nodes.length === 2 && nodes.every((e) => e.clientHeight > 0 && e.scrollWidth <= e.clientWidth + 1)));
    assert.ok(await page.locator('.send').evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }));
  }
  // CHAT-018: 已删除排队发送功能，停止生成后草稿与附件保留不被覆盖
  assert.equal(await page.getByTitle('本轮成功后自动发送').count(), 0);
  assert.equal(await page.locator('.queue-card').count(), 0);
  const runningTid = await page.evaluate(async () => (await window.chat.list()).find((t) => t.messages.at(-1)?.status === 'generating').id);
  await page.evaluate((tid) => window.chat.stop(tid), runningTid);
  await page.getByText('已停止生成').waitFor();
  assert.equal(await input.textContent(), draft);
  await page.getByLabel('仅本轮使用').waitFor();
  const firstHeadingVisible = () => page.waitForFunction(() => {
    const heading = document.querySelector('.markdown h2').getBoundingClientRect();
    const viewport = document.querySelector('.viewport').getBoundingClientRect();
    return heading.height > 0 && heading.y >= viewport.y && heading.bottom <= viewport.bottom;
  });
  await page.getByTitle('收起回答').click();
  await page.locator('.reading summary').click();
  await page.locator('.reading button').first().click();
  await firstHeadingVisible();
  await page.getByTitle('收起回答').click();
  await page.keyboard.press('Control+k');
  await page.getByLabel('搜索对话').fill('长文示例');
  await page.locator('.hit').click();
  await firstHeadingVisible();
  assert.equal(await input.textContent(), draft);
}

const composerMetrics = (page) => page.evaluate(() => {
  const rect = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), bottom: +b.bottom.toFixed(1), width: +b.width.toFixed(1), height: +b.height.toFixed(1) };
  };
  const vp = document.querySelector('.viewport');
  const firstH = document.querySelector('.markdown h2');
  const lastP = document.querySelector('.markdown p:last-of-type');
  return {
    intro: rect('.intro'),
    composer: rect('.composer'),
    writeArea: rect('.write-area'),
    draftInfo: rect('.draft-info'),
    materials: rect('.materials'),
    attachmentBar: rect('.attachment-bar'),
    viewport: rect('.viewport'),
    footer: rect('footer'),
    materialBoxes: Array.from(document.querySelectorAll('.material')).map((el) => {
      const b = el.getBoundingClientRect();
      return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), width: +b.width.toFixed(1), height: +b.height.toFixed(1) };
    }),
    scrollTop: vp ? +vp.scrollTop.toFixed(1) : null,
    firstH: firstH ? +firstH.getBoundingClientRect().y.toFixed(1) : null,
    lastP: lastP ? +lastP.getBoundingClientRect().y.toFixed(1) : null,
    children: document.querySelectorAll('.write-area > *').length,
    webHints: document.querySelectorAll('.web-hint').length,
  };
});

// CHAT-005: 切换联网、提及深度研究、可复用资料及排队撤回不应引起输入区或正文位移。
export async function checkComposerStability(page, app) {
  const input = page.getByLabel('消息', { exact: true });
  const web = page.locator('.composer').getByRole('button', { name: '联网', exact: true });
  const picker = page.locator('.composer .model-picker-trigger');
  const settle = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const setDark = async (dark) => {
    const isDark = await page.locator('html.dark').count() > 0;
    if (isDark !== dark) {
      await page.getByTitle(dark ? '深色外观' : '浅色外观').click();
      await page.locator('html.dark').waitFor({ state: dark ? 'attached' : 'detached' });
    }
  };
  const assertStable = (before, after, label) => {
    assert.equal(after.webHints, 0, label + ' 不应出现 .web-hint');
    assert.equal(after.children, 1, label + ' 不应新增框下占位');
    assert.deepEqual(after.intro, before.intro, label + ' 首页字标位移');
    assert.deepEqual(after.composer, before.composer, label + ' 输入框位移或高度变化');
    assert.deepEqual(after.writeArea, before.writeArea, label + ' write-area 尺寸变化');
    assert.deepEqual(after.draftInfo, before.draftInfo, label + ' draft-info 尺寸变化');
    assert.deepEqual(after.materials, before.materials, label + ' materials 容器尺寸变化');
    assert.deepEqual(after.attachmentBar, before.attachmentBar, label + ' attachment-bar 尺寸变化');
    assert.deepEqual(after.materialBoxes, before.materialBoxes, label + ' 附件卡片位置或尺寸变化');
    assert.deepEqual(after.viewport, before.viewport, label + ' 消息可视区变化');
    assert.deepEqual(after.footer, before.footer, label + ' 上下文用量位置变化');
    assert.equal(after.scrollTop, before.scrollTop, label + ' 滚动位置变化');
    assert.equal(after.firstH, before.firstH, label + ' 顶部标题位移');
    assert.equal(after.lastP, before.lastP, label + ' 底部正文位移');
  };

  // 1. 新对话首页：明暗主题 × 常规与 600x480 窄窗
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  for (const dark of [false, true]) {
    await setDark(dark);
    for (const size of [{ width: 1220, height: 810 }, { width: 600, height: 480 }]) {
      const tag = `首页 ${dark ? '暗色' : '浅色'} ${size.width}x${size.height}`;
      await page.setViewportSize(size);
      await input.click();
      await input.fill('固定草稿，检查联网开关位置');
      const base = await composerMetrics(page);
      assert.equal(base.webHints, 0);
      assert.equal(base.children, 1);
      assert.match(await web.getAttribute('title') ?? '', /仅本次发送.*计费/);
      for (let i = 0; i < 2; i++) {
        await web.click();
        assert.equal(await web.getAttribute('aria-pressed'), 'true');
        assertStable(base, await composerMetrics(page), tag + ' 开启联网');
        await web.click();
        assert.equal(await web.getAttribute('aria-pressed'), 'false');
        assertStable(base, await composerMetrics(page), tag + ' 关闭联网');
      }
      // 对照：模型与思考设置弹层（开启、切档位、关闭）、加号菜单、@Task 均零位移
      await picker.click();
      await page.locator('.model-popover').waitFor();
      assertStable(base, await composerMetrics(page), tag + ' 打开模型与思考面板');
      await page.locator('.model-popover').getByRole('radio', { name: '高', exact: true }).click();
      assertStable(base, await composerMetrics(page), tag + ' 切换思考强度为高');
      await page.locator('.model-popover').getByRole('radio', { name: '关闭', exact: true }).click();
      await page.keyboard.press('Escape');
      await page.locator('.model-popover').waitFor({ state: 'detached' });
      assertStable(base, await composerMetrics(page), tag + ' 关闭模型与思考面板');
      await page.getByTitle('添加文件或提及').click();
      await page.getByRole('option', { name: /深度研究/ }).waitFor();
      assertStable(base, await composerMetrics(page), tag + ' 加号菜单');
      await page.keyboard.press('Escape');
      await page.locator('.mention-menu').waitFor({ state: 'detached' });

      await input.click();
      await input.fill('请介绍');
      await page.keyboard.insertText('@Ta');
      await page.getByRole('option', { name: /Task/ }).waitFor();
      const beforeTask = await composerMetrics(page);
      await input.press('Enter');
      await input.locator('.mention').waitFor();
      assertStable(beforeTask, await composerMetrics(page), tag + ' @Task');

      // 独立验证 @深度研究：菜单保留联网与费用说明，选择/删除/撤销无位移
      await input.click();
      await input.fill('请用');
      await page.keyboard.insertText('@深度');
      const researchOption = page.getByRole('option', { name: /深度研究/ });
      await researchOption.waitFor();
      assert.match(await researchOption.innerText(), /联网[\s\S]*费用/);
      const beforeResearch = await composerMetrics(page);
      await input.press('Enter');
      await input.locator('.mention').waitFor();
      assert.equal(await web.getAttribute('aria-pressed'), 'true');
      assert.ok(await web.isDisabled());
      assertStable(beforeResearch, await composerMetrics(page), tag + ' 选择 @深度研究');
      await input.press('Backspace');
      assert.equal(await web.getAttribute('aria-pressed'), 'false');
      assertStable(beforeResearch, await composerMetrics(page), tag + ' 删除 @深度研究');
      await input.press('Control+z');
      await input.locator('.mention').waitFor();
      assertStable(beforeResearch, await composerMetrics(page), tag + ' 撤销 @深度研究');

      // 冲突边界：@深度研究 + 新文件阻止发送，移除文件后清晰恢复且无残留提示
      await page.locator('input[type=file]').setInputFiles({
        name: 'conflict.txt', mimeType: 'text/plain', buffer: Buffer.from('冲突测试内容'),
      });
      await page.getByRole('alert').filter({ hasText: '请移除文件或联网提及，再发送。' }).waitFor();
      assert.ok(await page.getByTitle('发送消息 (Enter)').isDisabled());
      await page.getByTitle('移除 conflict.txt').click();
      await page.locator('.write-area > .error').waitFor({ state: 'detached' });
      assert.ok(!await page.getByTitle('发送消息 (Enter)').isDisabled());
      assertStable(beforeResearch, await composerMetrics(page), tag + ' 移除冲突文件后');
      await input.fill('');
    }
  }

  // 2. 已有长回答对话：底部跟随 + 上翻阅读，明暗主题 × 常规与窄窗，上下文用量可展开
  await setDark(false);
  await page.setViewportSize({ width: 1220, height: 810 });
  const longReply = '## 长文稳定性测试\n\n' +
    Array.from({ length: 32 }, (_, i) => `第 ${i + 1} 段用于检查切换联网时正文是否跳动。`).join('\n\n');
  await app.evaluate((_, text) => { globalThis.rich = text; }, longReply);
  await input.click();
  await input.fill('生成长文检查切换联网');
  await input.press('Enter');
  await page.getByRole('heading', { name: '长文稳定性测试' }).waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();

  for (const dark of [false, true]) {
    await setDark(dark);
    for (const size of [{ width: 1220, height: 810 }, { width: 600, height: 480 }]) {
      const tag = `已有对话 ${dark ? '暗色' : '浅色'} ${size.width}x${size.height}`;
      await page.setViewportSize(size);
      await input.click();
      await input.fill('追问固定草稿');
      // 底部状态
      await page.evaluate(() => { const vp = document.querySelector('.viewport'); vp.scrollTop = vp.scrollHeight; });
      const atBottom = await composerMetrics(page);
      await web.click();
      assertStable(atBottom, await composerMetrics(page), tag + ' 底部开启联网');
      assert.equal(await page.locator('.context-info, #context-report').count(), 0);
      await web.click();
      assertStable(atBottom, await composerMetrics(page), tag + ' 底部关闭联网');

      // 上翻阅读状态
      await page.evaluate(() => { const vp = document.querySelector('.viewport'); vp.scrollTop = 100; });
      const scrolledUp = await composerMetrics(page);
      await web.click();
      assertStable(scrolledUp, await composerMetrics(page), tag + ' 上翻开启联网');
      if (dark && size.width === 600) await page.screenshot({ path: 'build/desktop-web-toggle-dark.png', scale: 'css' });
      await web.click();
      assertStable(scrolledUp, await composerMetrics(page), tag + ' 上翻关闭联网');
    }
  }

  // 3. 会话已有可复用资料：常规、窄主栏（761x480 + 侧栏）与 600x480 切换联网高度不变且保持跳过旧文件
  await setDark(false);
  await page.setViewportSize({ width: 1220, height: 810 });
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await page.locator('input[type=file]').setInputFiles({
    name: 'reusable.txt', mimeType: 'text/plain', buffer: Buffer.from('可复用资料片段'),
  });
  await page.getByText(/将发送/).waitFor();
  await app.evaluate((_, text) => { globalThis.rich = text; }, longReply);
  await input.click();
  await input.fill('保存可复用资料');
  await input.press('Enter');
  await page.getByRole('heading', { name: '长文稳定性测试' }).waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();

  // 3. 会话已有可复用资料：CHAT-019 普通联网与会话文件独立可控且零位移；@深度研究仍排除旧文件
  for (const size of [{ width: 1220, height: 810 }, { width: 761, height: 480 }, { width: 600, height: 480 }]) {
    const tag = `可复用资料 ${size.width}x${size.height}`;
    await page.setViewportSize(size);
    // CHAT-018: 追问轮不再在输入区常驻展示旧文件或独立复用条，仅保留工具栏轻量开关
    assert.equal(await page.locator('.file-policy, .draft-info').count(), 0);
    const reuseBtn = page.getByRole('button', { name: '包含会话文件', exact: true });
    assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'true');
    assert.ok(!await reuseBtn.isDisabled());
    const base = await composerMetrics(page);
    await web.click();
    assert.equal(await web.getAttribute('aria-pressed'), 'true');
    assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'true');
    assert.ok(!await reuseBtn.isDisabled());
    assertStable(base, await composerMetrics(page), tag + ' 开启普通联网保持会话文件可用');
    await reuseBtn.click();
    assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'false');
    assertStable(base, await composerMetrics(page), tag + ' 联网状态下独立排除旧文件');
    await reuseBtn.click();
    assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'true');
    await web.click();
    assert.equal(await web.getAttribute('aria-pressed'), 'false');
    assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'true');
    assert.ok(!await reuseBtn.isDisabled());
    assertStable(base, await composerMetrics(page), tag + ' 关闭联网');
    // @深度研究 仍保持排除会话文件的既有规则
    await input.click();
    await page.keyboard.insertText('@深度');
    await page.getByRole('option', { name: /深度研究/ }).waitFor();
    await input.press('Enter');
    await input.locator('.mention').waitFor();
    assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'false');
    assert.ok(await reuseBtn.isDisabled());
    assert.match(await reuseBtn.getAttribute('title') ?? '', /使用联网提及时不附带会话文件/);
    await input.press('Backspace');
    assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'true');
    assert.ok(!await reuseBtn.isDisabled());
  }

  // 4. 生成中状态切换（停止↔发送、联网、深度思考、提及）稳定性（无排队按钮）
  await page.setViewportSize({ width: 1220, height: 810 });
  await app.evaluate((_, text) => { globalThis.rich = text; }, longReply);
  await input.click();
  await input.fill('开启生成检查稳定性');
  await input.press('Enter');
  await page.locator('article').nth(1).getByRole('heading', { name: '长文稳定性测试' }).waitFor();

  // 生成中切换停止↔发送按钮（输入/清空单行文本）及联网/思考开关均不跳动
  for (const size of [{ width: 1220, height: 810 }, { width: 600, height: 480 }]) {
    const tag = `生成中切换 ${size.width}x${size.height}`;
    await page.setViewportSize(size);
    await input.fill('');
    await settle();
    const emptyBase = await composerMetrics(page);
    await input.fill('单行追加文本');
    await page.getByTitle('追加到当前任务 (Enter)').waitFor();
    assert.equal(await page.getByTitle('本轮成功后自动发送').count(), 0);
    assertStable(emptyBase, await composerMetrics(page), tag + ' 停止切换发送');
    await web.click();
    assertStable(emptyBase, await composerMetrics(page), tag + ' 运行中开启联网');
    await web.click();
    assertStable(emptyBase, await composerMetrics(page), tag + ' 运行中关闭联网');
    // CHAT-015: 运行中主框统一模型与思考控件固定反映当前任务状态且禁用，不造成位移
    assert.ok(await picker.isDisabled());
    assert.equal(await picker.getAttribute('data-effort'), 'off');
    assertStable(emptyBase, await composerMetrics(page), tag + ' 运行中模型与思考固定态');
    await input.fill('');
    await page.getByTitle('停止生成').waitFor();
    assertStable(emptyBase, await composerMetrics(page), tag + ' 清空恢复停止');
  }

  await page.getByTitle('停止生成').click();
  await page.getByText('已停止生成').waitFor();
  await page.setViewportSize({ width: 1220, height: 810 });
}
