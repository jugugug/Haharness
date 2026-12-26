import assert from 'node:assert/strict';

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
    [...el.querySelectorAll('button, .model')].map((b) => ({
      name: b.textContent || b.title, x: b.getBoundingClientRect().left,
    })));
  assert.deepEqual(tools.map((b) => b.name), ['添加文件或提及', '深度思考', '联网', 'DeepSeek Flash', '发送消息 (Enter)']);
  assert.ok(tools.every((b, i) => !i || b.x > tools[i - 1].x));
  assert.ok(tools[1].x - tools[0].x > tools[4].x - tools[1].x);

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
  await page.locator('.tools .model').waitFor({ state: 'hidden' });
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

// 长回复仍在生成时，补充针对当前轮，附件和多行草稿留给下一轮。
export async function checkWhileWriting(page, app) {
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await app.evaluate(() => { globalThis.rich = '## 长文示例\n\n' + '正在撰写段落。\n\n'.repeat(48) + '## 结束语'; });
  const input = page.getByLabel('消息', { exact: true });
  await input.fill('写一篇长文');
  await input.press('Enter');
  await page.getByRole('heading', { name: '长文示例' }).waitFor();
  await page.setViewportSize({ width: 761, height: 480 });
  await page.getByRole('button', { name: '补充要求' }).click();
  const extra = page.getByLabel('本轮补充要求');
  await extra.fill('加一个例子');
  await page.locator('input[type=file]').setInputFiles([
    { name: '下一轮的资料.txt', mimeType: 'text/plain', buffer: Buffer.from('请在下一轮使用') },
  ]);
  await page.getByLabel('新文件使用范围').waitFor();
  const draft = '下一轮的长草稿。'.repeat(60);
  await input.fill(draft);
  await page.waitForFunction(() => {
    const viewport = document.querySelector('.viewport');
    return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 2;
  });
  for (const width of [761, 600]) {
    await page.setViewportSize({ width, height: 480 });
    await page.locator('aside').waitFor({ state: width === 600 ? 'detached' : 'visible' });
    await page.screenshot({ path: 'build/desktop-writing-' + width + '.png', scale: 'css' });
    assert.equal(await extra.inputValue(), '加一个例子');
    assert.equal(await input.textContent(), draft);
    assert.ok(await input.evaluate((el) => el.clientHeight % 20 === 0));
    assert.ok(await page.locator('.draft-info').evaluate((el) =>
      el.querySelector('.material').getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1));
    assert.ok(await page.locator('.tools, .run-controls, .draft-info').evaluateAll((nodes) =>
      nodes.length === 3 && nodes.every((e) => e.clientHeight > 0 && e.scrollWidth <= e.clientWidth + 1)));
    assert.ok(await page.locator('.send').evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }));
  }
  await page.getByTitle('停止生成').click();
  await page.getByText('加入草稿').click();
  assert.equal(await input.textContent(), draft + '\n加一个例子');
  await page.getByLabel('新文件使用范围').waitFor();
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
  assert.equal(await input.textContent(), draft + '\n加一个例子');
}
