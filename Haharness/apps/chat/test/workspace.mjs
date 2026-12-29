import { card, report } from './fixtures.mjs';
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
  await page.locator('.attachment-preview-dialog').getByText('展示测试资料', { exact: true }).waitFor();
  await page.getByTitle('关闭预览').click();
  await page.locator('.attachment-preview-dialog').waitFor({ state: 'detached' });
  await page.locator('.composer .model-picker-trigger').click();
  await page.locator('.model-popover').getByRole('radio', { name: '高', exact: true }).click();
  await page.keyboard.press('Escape');
  assert.equal(await tool('联网').getAttribute('aria-pressed'), 'false');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  assert.equal(await input.textContent(), '给我一份阅读示例');
  await page.screenshot({ path: 'build/desktop-draft.png', scale: 'css' });

  const rich = [
    '## 计算示例', '数学表达式 $a^2+b^2=c^2$。', '',
    '```js', 'function double(x) {', '  return x * 2;', '}', '```', '',
    '## 验证清单', '| 参数 | 结果 |', '| --- | --- |', '| 输入 | 12 |', '',
    '## 参考链接',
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
  assert.match(await page.locator('.markdown h2').first().evaluate((el) => getComputedStyle(el).fontFamily), /Noto Serif SC/);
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
  const actions = page.locator('.reply-actions');
  const fold = actions.getByTitle('收起回答');
  const toc = page.locator('.reading');
  assert.equal(await fold.innerText(), '');
  assert.ok(await actions.locator('.icon svg').evaluateAll((icons) =>
    icons.length === 4 && icons.every((icon) => icon.getBoundingClientRect().width <= 13)));
  const replyTitles = await actions.locator('> button').evaluateAll((btns) => btns.map((b) => b.title));
  assert.match(replyTitles[0] ?? '', /^(?:复制回复|已复制)$/);
  assert.deepEqual(replyTitles.slice(1), ['朗读回答', '重新生成', '收起回答']);
  assert.ok(await toc.locator('summary').evaluate((e) => {
    const style = getComputedStyle(e);
    return e.textContent === '目录' && style.fontFamily.includes('Noto Serif SC') &&
      style.backgroundColor === 'rgba(0, 0, 0, 0)' && !e.querySelector('svg');
  }));
  assert.equal(await page.locator('.reply .context-info, .reply .usage').count(), 0);
  assert.doesNotMatch(await page.locator('main').innerText(), /AI 生成的内容可能有误/);
  await fold.click();
  assert.ok(await page.locator('.markdown').isHidden());
  await actions.getByTitle('展开回答').click();
  await page.locator('.markdown:visible').waitFor();
  await page.screenshot({ path: 'build/desktop-reading.png', scale: 'css' });
  await fold.click();
  await toc.locator('summary').click();
  await toc.getByRole('button', { name: '验证清单' }).click();
  assert.ok(!await toc.evaluate((e) => e.open));
  await page.locator('.markdown:visible').waitFor();
  await fold.click();
  await page.getByLabel('搜索对话').fill('验证清单');
  await page.locator('.hit').click();
  await page.locator('.markdown:visible').waitFor();
  await page.waitForFunction(() => CSS.highlights.get('search-hit')?.size);
  // CHAT-018: 选中文字保留原生选择，不出现引用浮层或固定决定入口
  await page.locator('.markdown h2').first().evaluate((node) => {
    const r = document.createRange();
    r.selectNodeContents(node);
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(r);
    node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  assert.equal(await page.locator('.quote-selection').count(), 0);
  assert.equal(await page.getByText('引用选中内容').count(), 0);
  assert.equal(await page.getByText('固定为当前决定').count(), 0);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await input.click();
  await input.press('ArrowUp');
  assert.equal(await input.textContent(), '给我一份阅读示例');
  await input.fill('解释一下');
  await app.evaluate(() => { globalThis.rich = '## 简短一\n结论一。\n\n## 简短二\n**结论二**。'; });
  await input.press('Enter');
  await page.locator('article').nth(1).locator('.markdown strong').waitFor();
  assert.equal(await app.evaluate(() => globalThis.thinking), 'disabled');
  await app.evaluate(() => globalThis.finish());
  await page.locator('article').nth(1).getByTitle('复制回复').waitFor();
  // CHAT-018: 简短双标题回答不应出现无导航价值的目录与折叠按钮
  assert.equal(await page.locator('article').nth(1).locator('.reading, .fold-reply').count(), 0);
  await input.fill('保留的草稿');
  assert.equal(await input.textContent(), '保留的草稿');
  await page.getByTitle('对话选项').click();
  await page.getByRole('menuitem', { name: '重命名' }).click();
  await page.getByLabel('对话名称').fill('阅读笔记');
  await tool('保存').click();
  await page.getByTitle('阅读笔记').waitFor();
  await page.getByTitle('对话选项').click();
  await page.getByRole('menuitem', { name: /分组/ }).click();
  await page.getByLabel('分组', { exact: true }).fill('读书');
  await tool('保存').click();
  await page.getByTitle('对话选项').click();
  await page.getByRole('menuitem', { name: '置顶' }).click();
  await page.getByTitle('对话选项').click();
  await page.getByRole('menuitem', { name: '归档' }).click();
  const filePath = join(profile, 'notes.md');
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
  }, filePath);
  await page.getByTitle('对话选项').click();
  await page.getByRole('menuitem', { name: '导出 Markdown' }).click();
  await page.getByText('已导出 Markdown').waitFor();
  const md = await readFile(filePath, 'utf8');
  assert.match(md, /展示测试资料/);
  assert.doesNotMatch(md, /private-marker|保留的草稿|大家都喊我青禾/);
  await page.keyboard.press('Control+n');
  await page.locator('h1.intro').waitFor();
  assert.equal(await input.textContent(), '');
  await page.getByLabel('搜索对话').fill('验证清单');
  await page.locator('.hit').click();
  await page.locator('.reply.highlight').waitFor();
  assert.ok(await page.evaluate(() => CSS.highlights.get('search-hit')?.size));
  assert.equal(await input.textContent(), '保留的草稿');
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
  await page.locator('.thread-menu').waitFor();
  await page.screenshot({ path: 'build/desktop-organize.png', scale: 'css' });
  await page.keyboard.press('Escape');
  await page.locator('.thread-menu').waitFor({ state: 'detached' });
}

export async function checkDocuments(page, app) {
  await page.keyboard.press('Control+n');
  const input = page.getByLabel('消息', { exact: true });
  await input.fill('南区的数值是多少？最后一页画了什么？');
  await page.locator('input[type=file]').setInputFiles({ name: '区域简报.pdf',
    mimeType: 'application/pdf', buffer: report() });
  await page.getByText('3 部分', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByTitle('区域简报.pdf', { exact: true }).click();
  await page.locator('.preview-segment input').first().uncheck();
  await page.getByText('当前仅发送 2 / 3 部分').waitFor();
  await page.getByTitle('关闭预览').click();
  await page.locator('.attachment-preview-dialog').waitFor({ state: 'detached' });
  await page.getByText('发送 2 / 3 部分', { exact: true }).waitFor();
  assert.ok(!await page.getByRole('button', { name: '联网', exact: true }).isDisabled());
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
  assert.doesNotMatch(await page.locator('.markdown').first().innerText(), /【资料\d+】/);
  assert.equal(await page.locator('.source-links, .context-info').count(), 0);
  await page.locator('.inline-cite').first().waitFor();
  await input.fill('再看一下最后一页，图形是什么颜色？');
  await app.evaluate(() => { globalThis.rich = '是**绿色**。'; });
  await input.press('Enter');
  await page.locator('article').last().locator('.markdown strong').waitFor();
  assert.match((await app.evaluate(() => globalThis.questions.at(-1)))[1].image_url.url, /^data:image\/jpeg/);
  await app.evaluate(() => globalThis.finish());
  await page.locator('article').last().getByTitle('复制回复').waitFor();
  assert.equal(await page.locator('.source-links, .context-info, .file-policy').count(), 0);
  await page.screenshot({ path: 'build/desktop-reuse.png', scale: 'css' });
  await page.locator('article').first().locator('.sources-panel summary', { hasText: /来源 · 2/ }).click();
  await page.locator('article').first().locator('.sources-panel .source-jump').last().click();
  await page.locator('.reference[open] .sent-full').waitFor();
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
  assert.equal(await page.locator('.context-info, #context-report').count(), 0);
  await page.locator('.question').first().scrollIntoViewIfNeeded();
  await page.locator('.question').first().evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(range);
    node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  assert.equal(await page.locator('.quote-selection, .pinned-decision').count(), 0);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());

  // 原生 Skia / Worker 生命周期压力回归：通过真实 chat:parse IPC 连续并发提交多份图片与扫描 PDF
  const pngBytes = Array.from(card());
  const pdfBytes = Array.from(report());
  const parsedBatch = await page.evaluate(async ({ png, pdf }) => {
    const toAb = (arr) => Uint8Array.from(arr).buffer;
    const tasks = [];
    for (let i = 0; i < 12; i++) {
      tasks.push(window.chat.parseFile(`stress-${i}.png`, toAb(png)));
    }
    for (let i = 0; i < 3; i++) {
      tasks.push(window.chat.parseFile(`stress-${i}.pdf`, toAb(pdf)));
    }
    const results = await Promise.all(tasks);
    return results.map((segs) => segs.length);
  }, { png: pngBytes, pdf: pdfBytes });
  assert.equal(parsedBatch.length, 15);
  assert.ok(parsedBatch.slice(0, 12).every((n) => n === 1));
  assert.ok(parsedBatch.slice(12).every((n) => n === 3));

  // CHAT-007: 统一输入框与连续消息时间线、首字前与输出中追加、三方队列隔离与完成瞬间竞态
  await checkUnifiedComposerAndQueue(page, app);
}

export async function checkUnifiedComposerAndQueue(page, app) {
  const input = page.getByLabel('消息', { exact: true });

  // 1. 输出中连续追加：验证右下角状态机（空闲发送→运行空停止→空格换行不停止→输入发送→清空停止）、中文输入法、Shift+Enter、连续气泡顺序与重启持久
  await page.keyboard.press('Control+n');
  await page.locator('h1').waitFor();
  await page.locator('.composer .model-picker-trigger').click();
  await page.locator('.model-popover').getByRole('radio', { name: '高', exact: true }).click();
  await page.keyboard.press('Escape');
  await input.fill('先写故事');
  await input.press('Enter');
  await page.locator('.markdown strong').waitFor();

  // 空框为停止方块；空格与换行仍为停止方块，且 Enter 不会触发停止
  await page.getByTitle('停止生成').waitFor();
  await input.press('Enter');
  await page.getByTitle('停止生成').waitFor();
  await input.fill('   ');
  await input.press('Shift+Enter');
  await page.getByTitle('停止生成').waitFor();
  await input.press('Enter');
  await page.getByTitle('停止生成').waitFor();

  // 中文输入法合成期间按 Enter 不发送也不停止
  await input.fill('只报告');
  await page.getByTitle('追加到当前任务 (Enter)').waitFor();
  await input.evaluate((el) => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', isComposing: true }));
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  });
  assert.equal(await page.locator('.revision-user').count(), 0);

  // 清空后恢复停止方块，再输入有效内容追加到本轮
  await input.fill('');
  await page.getByTitle('停止生成').waitFor();
  await input.fill('只报告号码');
  await input.press('Shift+Enter');
  await page.keyboard.insertText('第二行说明');
  assert.ok((await input.textContent()).includes('\n'));
  await app.evaluate(() => { globalThis.rich = '新要求 **735**'; });
  await page.getByTitle('追加到当前任务 (Enter)').click();
  await page.getByTitle('停止生成').waitFor();
  await page.getByText('735', { exact: true }).waitFor();
  assert.match(await app.evaluate(() => globalThis.questions.at(-1)), /只报告号码/);
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();

  // 验证顺序为：原问题 → 已展示的回答片段 → 用户追加 → 更新后的回答（且无旧通栏）
  const timelineText = await page.locator('article').innerText();
  assert.equal(await page.locator('.addition').count(), 0);
  assert.ok(timelineText.indexOf('先写故事') < timelineText.indexOf('流式回复'));
  assert.ok(timelineText.indexOf('流式回复') < timelineText.indexOf('只报告号码'));
  assert.ok(timelineText.indexOf('只报告号码') < timelineText.indexOf('新要求 735'));
  await page.screenshot({ path: 'build/desktop-steer.png', scale: 'css' });

  // 2. 首字到达前追加 -> 连续显示用户气泡，不造空回答
  await page.keyboard.press('Control+n');
  await page.locator('h1').waitFor();
  await app.evaluate(() => {
    globalThis.prevFetchBeforeFirst = globalThis.fetch;
    globalThis.beforeFirstCount = 0;
    globalThis.fetch = async (_, { body, signal }) => {
      const { messages } = JSON.parse(body);
      globalThis.beforeFirstCount++;
      globalThis.lastBeforeFirstBody = messages;
      if (globalThis.beforeFirstCount === 1) {
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      }
      return new Response(
        'data: ' + JSON.stringify({ model: 'offline', choices: [{ delta: { content: '首字前追加后的完整回答' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n',
      );
    };
  });
  try {
    await input.fill('首字前原问题');
    await input.press('Enter');
    await page.getByTitle('停止生成').waitFor();
    await input.fill('首字前立刻追加');
    await input.press('Enter');
    await page.getByText('首字前追加后的完整回答').waitFor();
    assert.equal(await page.locator('.revision-draft').count(), 0, '尚无正文时不应构造空回答片段');
    assert.equal(await page.locator('.revision-user .question').count(), 1);
  } finally {
    await app.evaluate(() => { globalThis.fetch = globalThis.prevFetchBeforeFirst; });
  }

  // 3. 冲突提示不触发停止 & 直接追加 + 切会话草稿隔离 + 完成/停止后迟到追加拦截（无排队功能）
  await page.keyboard.press('Control+n');
  await page.locator('h1').waitFor();
  await page.locator('input[type=file]').setInputFiles({
    name: 'task-file.txt', mimeType: 'text/plain', buffer: Buffer.from('当前任务本地文件内容'),
  });
  await page.getByText(/将发送/).waitFor();
  await input.fill('分析本轮本地文件');
  await input.press('Enter');
  await page.locator('.markdown strong').waitFor();

  // 含文件运行任务中尝试追加 @深度研究 -> 主进程拒绝冲突，保留输入，右下角保持发送箭头不误触停止
  await input.fill('再加');
  await page.keyboard.insertText('@深度');
  await page.getByRole('option', { name: /深度研究/ }).waitFor();
  await input.press('Enter');
  await input.press('Enter');
  await page.locator('.write-area > .error').filter({ hasText: /已包含本地文件/ }).waitFor();
  assert.ok((await input.textContent()).includes('深度研究'));
  await page.getByTitle('追加到当前任务 (Enter)').waitFor();
  assert.equal(await page.getByTitle('本轮成功后自动发送').count(), 0);
  await input.fill('');

  await app.evaluate(() => { globalThis.rich = '收到追加B后的回复'; });
  await input.fill('追加消息B');
  await input.press('Enter');
  await page.locator('.revision-user .question').getByText('追加消息B').waitFor();
  await page.getByText('收到追加B后的回复').waitFor();

  // 输入未提交草稿 C，切换会话再切回，确认草稿保留且绝不自动发送
  await input.fill('独立草稿C');
  await page.keyboard.press('Control+n');
  await page.locator('h1').waitFor();
  assert.equal(await input.textContent(), '');
  await page.getByTitle('分析本轮本地文件').click();
  assert.equal(await input.textContent(), '独立草稿C');

  const raceMeta = await page.evaluate(async () => {
    const list = await window.chat.list();
    const t = list.find((item) => item.messages.at(-1)?.status === 'generating');
    return { thread: t.id, run: t.messages.at(-1).run.id };
  });
  await page.evaluate((tid) => window.chat.stop(tid), raceMeta.thread);
  await page.locator('article').first().getByText('已停止生成').waitFor();
  assert.equal(await page.locator('article').count(), 1, '停止后未提交草稿不得自动发送');
  assert.equal(await input.textContent(), '独立草稿C');

  // 完成/停止后向旧 runId 提交追加必须被主进程拒绝，且不得擅自转为下一轮发送
  const rejected = await page.evaluate(async ({ thread, run }) => {
    try {
      await window.chat.control(thread, run, { type: 'supplement', text: '迟到追加' });
      return false;
    } catch { return true; }
  }, raceMeta);
  assert.equal(rejected, true);
  assert.equal(await page.locator('article').count(), 1);
  await input.fill('');
}
