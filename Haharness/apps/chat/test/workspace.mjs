import { report } from './fixtures.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';

export async function checkWorkspace(page, app, profile) {
  const input = page.getByLabel('消息', { exact: true });
  const tool = (name) => page.getByRole('button', { name, exact: true });
  await page.getByTitle('浅色外观').click();
  await page.keyboard.press('Control+n');
  await page.locator('h1').waitFor();
  const files = page.locator('input[type=file]');
  await files.setInputFiles([
    { name: 'brief.md', mimeType: 'text/markdown', buffer: Buffer.from('展示测试资料') },
    { name: 'remove.txt', mimeType: 'text/plain', buffer: Buffer.from('不应发送的文件内容') },
  ]);
  await page.getByTitle('移除 remove.txt').click();
  await input.evaluate((el) => {
    const files = new DataTransfer();
    files.items.add(new File(['preview'], 'pasted.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: files, bubbles: true, cancelable: true }));
  });
  await page.getByText(/图片无法识别/).waitFor();
  await input.fill('给我一份阅读示例');
  assert.ok(await page.getByTitle('发送消息 (Enter)').isDisabled());
  await page.getByTitle('移除 pasted.png').click();
  await page.getByTitle('brief.md', { exact: true }).click();
  await page.getByText('展示测试资料', { exact: true }).waitFor();
  await tool('深度思考').click();
  assert.equal(await tool('联网').getAttribute('aria-pressed'), 'false');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  assert.equal(await input.inputValue(), '给我一份阅读示例');
  await page.screenshot({ path: 'build/desktop-draft.png', scale: 'css' });

  const rich = [
    '## 计算示例', '数学表达式 $a^2+b^2=c^2$。', '',
    '```js', 'function double(x) {', '  return x * 2;', '}', '```', '',
    '## 验证清单', '| 参数 | 结果 |', '| --- | --- |', '| 输入 | 12 |', '',
    '[示例链接](https://example.org/read) [不可信](javascript:alert) [本地](file:///C:/secret)',
  ].join('\n');
  await app.evaluate((_, value) => { globalThis.rich = value; }, rich);
  await input.press('Enter');
  await page.locator('.code-block .hljs-keyword').first().waitFor();
  await page.locator('.markdown .katex').waitFor();
  assert.equal(await app.evaluate(() => globalThis.thinking), 'enabled');
  const payload = await app.evaluate(() => globalThis.questions.join(' '));
  assert.match(payload, /展示测试资料/);
  assert.doesNotMatch(payload, /不应发送的文件内容/);
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  await page.locator('.reading').waitFor();
  assert.equal(await page.locator('.markdown .safe-link').count(), 1);
  assert.equal(await page.locator('.markdown table').count(), 1);
  assert.doesNotMatch(await page.locator('article').innerText(), /private-marker/);
  // 可无损回写的常用格式只在主进程内暂存。存在未知格式时不覆盖系统剪贴板。
  const native = await app.evaluate(async ({ clipboard, ClipboardItem }) => {
    const items = await clipboard.read();
    const real = items.length <= 1 && items.every((item) => item.types.length > 0 &&
      item.types.every((type) => ['text/plain', 'image/png', 'text/html'].includes(type)));
    const previous = [];
    if (real) for (const item of items) {
      const saved = {};
      for (const type of item.types) saved[type] = await item.getType(type);
      previous.push(new ClipboardItem(saved));
    }
    const write = clipboard.writeText;
    let written;
    if (!real) clipboard.writeText = async (s) => { written = s; };
    const matches = async (s) => real ? (await clipboard.readText()).replaceAll('\r\n', '\n') === s : written === s;
    globalThis.restoreCopy = async () => {
      if (!real) clipboard.writeText = write;
      else if (written && await matches(written)) {
        if (previous.length) await clipboard.write(previous); else clipboard.clear();
      }
    };
    globalThis.checkCopy = async (s) => {
      if (real) written = s;
      return matches(s);
    };
    return real;
  });
  try {
    for (const [title, text] of [['复制问题', '给我一份阅读示例'], ['复制回复', rich + '\n\n第二段也已到达。'],
        ['复制代码','function double(x) {\n  return x * 2;\n}']]) {
      await page.getByTitle(title).click();
      if (title === '复制代码') await page.getByTitle(title).filter({ hasText: '已复制' }).waitFor();
      else await page.locator(title === '复制问题' ? '.question-actions' : '.reply-actions').getByTitle('已复制').waitFor();
      assert.ok(await app.evaluate((_, s) => globalThis.checkCopy(s), text), title);
    }
    console.log('Clipboard bridge OK. Native clipboard:', native);
  } finally { await app.evaluate(() => globalThis.restoreCopy()); }
  await page.getByText('收起回答', { exact: true }).click();
  assert.ok(await page.locator('.markdown').isHidden());
  await page.getByText('展开回答', { exact: true }).click();
  await page.screenshot({ path: 'build/desktop-reading.png', scale: 'css' });
  await page.locator('.reading summary').click();
  await page.locator('.reading details button').last().click();
  assert.ok(!await page.locator('.reading details').evaluate((e) => e.open));
  await page.locator('.markdown h2').first().evaluate((node) => {
    const r = document.createRange();
    r.selectNodeContents(node);
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(r);
    node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await tool('引用选中内容').click();
  await page.getByTitle('移除 引用回答').waitFor();
  await input.press('ArrowUp');
  assert.equal(await input.inputValue(), '给我一份阅读示例');
  await input.fill('解释一下');
  await input.press('Enter');
  await page.locator('article').nth(1).locator('.markdown strong').waitFor();
  assert.match((await app.evaluate(() => globalThis.questions)).at(-1), /引用回答.*计算示例/);
  assert.equal(await app.evaluate(() => globalThis.thinking), 'disabled');
  await input.fill('排队的问题');
  await page.getByTitle('本轮成功后自动发送').click();
  await tool('撤回到草稿').click();
  assert.equal(await input.inputValue(), '排队的问题');
  await page.getByTitle('本轮成功后自动发送').click();
  await app.evaluate(() => globalThis.finish());
  await page.locator('article').nth(2).locator('.markdown strong').waitFor();
  assert.match((await app.evaluate(() => globalThis.questions)).at(-1), /排队的问题$/);
  await input.fill('保留的草稿');
  await page.getByTitle('停止生成').click();
  await page.getByText('已停止生成').waitFor();
  await page.getByTitle('对话选项').click();
  await page.getByLabel('对话名称').fill('阅读笔记');
  await page.getByLabel('分组', { exact: true }).fill('读书');
  await page.getByLabel('置顶').check();
  await page.getByLabel('归档').check();
  const filePath = join(profile, 'notes.md');
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
  }, filePath);
  await tool('导出 Markdown').click();
  await page.getByText('已导出').waitFor();
  const md = await readFile(filePath, 'utf8');
  assert.match(md, /展示测试资料/);
  assert.doesNotMatch(md, /private-marker|保留的草稿|大家都喊我青禾/);
  await tool('保存').click();
  await page.keyboard.press('Control+n');
  await page.locator('h1.intro').waitFor();
  assert.equal(await input.inputValue(), '');
  await page.getByLabel('搜索对话').fill('验证清单');
  await page.locator('.hit').click();
  await page.locator('.reply.highlight').waitFor();
  assert.ok(await page.evaluate(() => CSS.highlights.get('search-hit')?.size));
  assert.equal(await input.inputValue(), '保留的草稿');
  await page.getByTitle('查看归档').click();
  await page.getByTitle('阅读笔记').waitFor();
  await page.screenshot({ path: 'build/desktop-archive.png', scale: 'css' });
  await page.getByTitle('深色外观').click();
  await page.locator('html.dark').waitFor();
  await page.setViewportSize({ width: 720, height: 680 });
  await page.locator('.markdown h2').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'build/desktop-reading-dark.png', scale: 'css' });
  assert.ok(await page.locator('.viewport').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.setViewportSize({ width: 1220, height: 810 });
  await page.getByTitle('浅色外观').click();
  await page.getByTitle('对话选项').click();
  await page.screenshot({ path: 'build/desktop-organize.png', scale: 'css' });
  await tool('取消').click();
}

export async function checkDocuments(page, app) {
  await page.keyboard.press('Control+n');
  const input = page.getByLabel('消息', { exact: true });
  await input.fill('南区的数值是多少？最后一页画了什么？');
  await page.locator('input[type=file]').setInputFiles({ name: '区域简报.pdf',
    mimeType: 'application/pdf', buffer: report() });
  await page.getByText(/自动选取 3/).waitFor({ timeout: 15000 });
  await page.getByTitle('区域简报.pdf', { exact: true }).click();
  await page.locator('.segments input').first().uncheck();
  await page.getByText(/手动选取 2/).waitFor();
  assert.ok(await page.getByRole('button', { name: '联网', exact: true }).isDisabled());
  await page.screenshot({ path: 'build/desktop-documents.png', scale: 'css' });
  await app.evaluate(() => { globalThis.rich = '南区为 **716**（第 2 页【资料1】）。第 3 页是绿色长方形【资料2】。'; });
  await input.press('Enter');
  await page.locator('.markdown strong').waitFor();
  const data = await app.evaluate(() => globalThis.questions.at(-1));
  assert.match(data[0].text, /South/);
  assert.doesNotMatch(data[0].text, /North/);
  assert.match(data[1].image_url.url, /^data:image\/jpeg;base64,/);
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  await input.fill('再看一下最后一页，图形是什么颜色？');
  await app.evaluate(() => { globalThis.rich = '是**绿色**。'; });
  await input.press('Enter');
  await page.locator('article').last().locator('.markdown strong').waitFor();
  assert.match((await app.evaluate(() => globalThis.questions.at(-1)))[1].image_url.url, /^data:image\/jpeg/);
  await app.evaluate(() => globalThis.finish());
  await page.locator('article').last().getByTitle('复制回复').waitFor();
  await page.getByText('已重新附带').waitFor();
  await page.screenshot({ path: 'build/desktop-reuse.png', scale: 'css' });
  await page.locator('.context-info summary').first().click();
  await page.locator('.source-links button').last().click();
  await page.locator('.reference[open] img').waitFor();
  await page.locator('.reference[open]').evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await page.screenshot({ path: 'build/desktop-sources.png', scale: 'css' });
  await page.getByText('删除本地副本', { exact: true }).last().click();
  await page.getByText('确认删除', { exact: true }).click();
  await page.getByText(/资料已删除/).first().waitFor();
  await input.fill('还有什么？');
  await input.press('Enter');
  await page.locator('article').last().locator('.markdown strong').waitFor();
  assert.doesNotMatch(JSON.stringify(await app.evaluate(() => globalThis.questions)), /South|716|image_url/);
  await app.evaluate(() => globalThis.finish());
  await page.locator('article').last().getByTitle('复制回复').waitFor();

  await page.keyboard.press('Control+n');
  await page.locator('h1').waitFor();
  for (const question of ['决定只做本地版。因为需要离线使用。下一步是补导出。', '请核对各地区的订单总量。' + '甲'.repeat(10500),
    '请汇总本周各站点的记录。' + '乙'.repeat(10500), '之前决定了什么？']) {
    if (question === '之前决定了什么？') {
      await app.evaluate(() => { globalThis.rich = '先做**本地版**，保证离线可用。下一步补上导出功能。'; });
    }
    await input.fill(question);
    await input.press('Enter');
    const last = page.locator('article').last();
    await page.getByTitle('停止生成').waitFor();
    await last.locator('.markdown strong').waitFor();
    await app.evaluate(() => globalThis.finish());
    await last.getByTitle('复制回复').waitFor();
  }
  const summary = page.locator('.context-info').last();
  await summary.locator('summary').click();
  await summary.getByText(/原话摘录.*只做本地版/).waitFor();
  await summary.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'build/desktop-context.png', scale: 'css' });
  await summary.getByText(/原话摘录.*只做本地版/).click();
  assert.ok(await page.locator('article').first().evaluate((el) => el.getBoundingClientRect().bottom > 0));
  await page.locator('.question').first().evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(range);
    node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.getByText('固定为当前决定').click();
  await page.locator('.pinned-decision').waitFor();
  await page.screenshot({ path: 'build/desktop-decision.png', scale: 'css' });
  await page.getByText('取消固定').click();
  await page.locator('.pinned-decision').waitFor({ state: 'hidden' });

  await page.keyboard.press('Control+n');
  await page.locator('h1').waitFor();
  await input.fill('写一篇文章');
  await input.press('Enter');
  await page.locator('.markdown strong').waitFor();
  await page.getByText('补充要求', { exact:true }).click();
  await page.getByLabel('本轮补充要求').fill('后续加一个结论');
  await input.fill('新草稿');
  await app.evaluate(() => globalThis.finish());
  await page.getByText('加入草稿').click();
  assert.equal(await input.inputValue(), '新草稿\n后续加一个结论');

  await page.keyboard.press('Control+n');
  await page.locator('h1').waitFor();
  await page.getByRole('button', { name:'深度思考', exact:true }).click();
  await input.fill('先写故事');
  await input.press('Enter');
  await page.locator('.markdown strong').waitFor();
  await page.getByText('补充要求', {exact:true}).click();
  await page.getByLabel('本轮补充要求').fill('只报告号码');
  await app.evaluate(() => { globalThis.rich = '新要求 **735**'; });
  await page.getByText('应用到本轮').click();
  await page.getByText('已提交给模型').waitFor();
  await page.getByText('735', { exact:true }).waitFor();
  assert.match(await app.evaluate(() => globalThis.questions.at(-1)), /只报告号码/);
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  assert.doesNotMatch(await page.locator('article').innerText(), /流式回复/);
  await page.screenshot({ path:'build/desktop-steer.png', scale:'css' });
}
