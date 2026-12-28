import { checkComposerStability, checkLayout, checkPreferences, checkWhileWriting } from './appearance.mjs';
import { checkAccountDesktop } from './account-desktop.mjs';
import { checkModelSelectionDesktop } from './model-desktop.mjs';
import { checkVisionDesktop } from './vision-desktop.mjs';
import { checkMediaDesktop } from './media-desktop.mjs';
import { checkStage5Desktop } from './stage5-desktop.mjs';
import { checkMemory3Desktop } from './memory-desktop.mjs';
import { checkAgent, checkDiagnostics, checkRecoveryAttachmentOrder, checkSecondRoundDesktop, checkThirdRoundDesktop } from './agent-desktop.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { checkWorkspace, checkDocuments } from './workspace.mjs';
import executablePath from 'electron';

const profile = await mkdtemp(join(tmpdir(), 'haharness-desktop-'));
let app;

async function start() {
  app = await electron.launch({
    executablePath,
    args: ['--user-data-dir=' + profile, resolve('apps/chat')],
    env: { ...process.env, DEEPSEEK_API_KEY: 'offline-test' },
    timeout: 18000,
  });
  const page = await app.firstWindow({ timeout: 12000 });
  page.setDefaultTimeout(6000);
  page.on('pageerror', (error) => console.error(error.message));
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  // 仅替换测试进程的网络端点，仍然执行 Chat、Hacore、解析器、IPC 和渲染。
  await app.evaluate(() => {
    globalThis.fetch = async (reqUrl, { body, signal } = {}) => {
      const target = String(reqUrl);
      const url = 'https://example.org/haharness';
      if (target.endsWith('/v1/tools/search')) {
        if (globalThis.pauseWeb) return new Promise((_, reject) => {
          signal.addEventListener('abort', () => { globalThis.webStopped = true; reject(signal.reason); });
        });
        return Response.json({ results: [{ url, title: '工具调用示例', snippet: '网页摘要', site_name: 'Example' }] });
      }
      if (target.endsWith('/v1/tools/fetch')) {
        if (globalThis.pauseWeb) return new Promise((_, reject) => {
          signal.addEventListener('abort', () => { globalThis.webStopped = true; reject(signal.reason); });
        });
        return Response.json({ title: '工具调用示例', content: '网页摘要全文' });
      }
      const { messages, stream, tools, thinking } = JSON.parse(body);
      globalThis.thinking = thinking.type;
      const last = messages.at(-1);
      if(last.role==='user' && last.content.toString().endsWith('研究测试申请') && tools?.some(t=>t.function?.name==='tools_request')) {
        const tool_calls=[{index:0,id:'req1',type:'function',function:{name:'tools_request',arguments:JSON.stringify({id:'deep_research',reason:'交叉核对公开来源'})}}];
        return new Response('data: '+JSON.stringify({model:'offline',choices:[{delta:{tool_calls},finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n');
      }
      const mixed = messages.findLast((m) => m.role === 'user')?.content.toString().endsWith('大家都喊我青禾，查一下工具设计。');
      if (mixed && last.role === 'user' && tools?.some((t) => t.function?.name === 'memory_save')) {
        const tool_calls = [{ index: 0, id: 'save-1', type: 'function',
          function: { name: 'memory_save', arguments: '{"text":"大家都喊我青禾","category":"nickname"}' } }];
        const event = { model: 'offline', choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] };
        return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n');
      }
      if (((mixed && last.tool_call_id === 'save-1') ||
          (last.role === 'user' && last.content.toString().endsWith('联网查询工具设计'))) &&
          tools?.some((tool) => tool.function?.name === 'web_search')) {
        const tool_calls = [{ index: 0, id: 'web-1', type: 'function',
          function: { name: 'web_search', arguments: '{"text":"工具设计"}' } }];
        const event = { model: 'offline', choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] };
        return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n');
      }
      globalThis.offeredWeb = !!tools?.some((tool) => tool.function?.name === 'web_search');
      if (!stream) throw new Error('expected stream');
      globalThis.identity = messages[0].content;
      globalThis.questions = messages.filter((m) => m.role !== 'system').map((message) => message.content);
      if (globalThis.failOnce) {
        globalThis.failOnce = false;
        return new Response('', { status: 429 });
      }
      return new Response(new ReadableStream({
        start(controller) {
          function write(content, finish_reason = null) {
            const chunk = { model: 'offline', choices: [{ delta: { content }, finish_reason }] };
            controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(chunk) + '\n\n'));
          }
          if (thinking.type === 'enabled') {
            const step = { model: 'offline', choices: [{ delta: { reasoning_content: 'private-marker' }, finish_reason: null }] };
            controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(step) + '\n\n'));
          }
          if (globalThis.rich) {
            write(globalThis.rich);
            globalThis.rich = '';
          } else write(mixed ? '青禾，查到了一个**工具设计**示例。' : '这是一个**流式回复**。');
          if (messages.at(-1).content.toString().startsWith('请从上面回答')) write('接着**续写**。');
          signal.addEventListener('abort', () => controller.error(new Error('aborted')));
          globalThis.finish = () => {
            write('\n\n第二段也已到达。', 'stop');
            controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
            controller.close();
          };
        },
      }));
    };
  });
  await page.getByLabel('消息', { exact: true }).waitFor();
  return page;
}

async function closeApp() {
  if (!app) return;
  const current = app;
  app = undefined;
  try {
    if (current.process().exitCode === null) await current.close();
  } catch { /* already closed */ }
}

try {
  let page = await start();
  const restart = async (between) => {
    await closeApp();
    if (between) await between();
    page = await start();
    return { page, app };
  };
  if (process.argv.includes('--account')) {
    await closeApp();
    await checkAccountDesktop();
    console.log('Electron account desktop test passed');
  } else if (process.argv.includes('--model')) {
    await checkModelSelectionDesktop(page, app);
    console.log('Electron model selection desktop test passed');
  } else if (process.argv.includes('--vision')) {
    await checkVisionDesktop(page, app);
    console.log('Electron vision desktop test passed');
  } else if (process.argv.includes('--media')) {
    await checkMediaDesktop(page, app);
    console.log('Electron media desktop test passed');
  } else if (process.argv.includes('--stage5')) {
    await checkStage5Desktop(page, app);
    console.log('Electron stage5 desktop test passed');
  } else if (process.argv.includes('--memory')) {
    ({ page, app } = await checkMemory3Desktop(page, app, restart));
    console.log('Electron memory 3.0 desktop test passed');
  } else if (process.argv.includes('--round2')) {
    await checkSecondRoundDesktop(page, app);
    console.log('Electron round2 desktop test passed');
  } else if (process.argv.includes('--round3')) {
    await checkThirdRoundDesktop(page, app);
    console.log('Electron round3 desktop test passed');
  } else if (process.argv.includes('--recovery-order')) {
    ({ page, app } = await checkRecoveryAttachmentOrder(page, app, profile, restart));
    console.log('Electron recovery-order desktop test passed');
  } else {
  assert.equal(await page.locator('.intro').innerText(), 'Haharness');
  assert.equal(await page.locator('.intro svg, .brand svg').count(), 0);
  await page.screenshot({ path: 'build/desktop-home.png', scale: 'css' });
  await checkLayout(page);

  const settings = page.getByRole('button', { name: '设置', exact: true });
  const memoryTab = page.getByRole('button', { name: '记忆', exact: true });
  const closeSettings = page.getByTitle('关闭设置');
  await settings.click();
  await checkPreferences(page);
  await page.getByRole('button', { name: /添加背景/ }).click();
  await page.getByLabel('关于你内容').fill('在测试环境进行设计');
  await page.locator('.note-edit').getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.note-text', { hasText: /^在测试环境进行设计$/ }).waitFor();
  const custom = page.getByLabel('自定义指令');
  await custom.fill('默认先给结论，使用简洁的中文。');
  await page.locator('.instruction-preview summary').click();
  await page.getByText(/用户长期交流偏好/).waitFor();
  await page.screenshot({ path: 'build/desktop-instructions.png', scale: 'css' });
  await custom.fill('');
  await memoryTab.click();
  await page.getByText('添加记忆').click();
  await page.getByLabel('记忆内容').fill('喜欢简洁');
  await page.getByLabel('记忆类型').selectOption('other');
  await page.screenshot({ path: 'build/desktop-memory-editor.png', scale: 'css' });
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.note-meta').filter({ hasText: '其他' }).filter({ hasText: '手动维护' }).waitFor();
  await page.screenshot({ path: 'build/desktop-memory-list.png', scale: 'css' });
  await page.getByLabel('搜索记忆').fill('简洁');
  await page.getByTitle('编辑记忆').click();
  await page.getByLabel('记忆内容').fill('简洁清晰');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('简洁清晰').first().waitFor();
  await page.getByTitle('删除记忆').click();
  await page.getByText('确认删除').click();
  await page.getByText('没有匹配的记忆').waitFor();
  await page.getByText('按需记忆 · 0').waitFor();
  await page.getByRole('button', { name: '个性化', exact: true }).click();
  await page.getByText('清空关于你').click();
  await page.getByText('确认清空').click();
  await page.getByText('关于你 · 0').waitFor();
  await closeSettings.click();
  const input = page.getByLabel('消息', { exact: true });
  await input.fill('请做一个流式输出测试');
  await input.press('Enter');
  await page.locator('.markdown strong').waitFor();
  assert.equal(await page.locator('.markdown').innerText(), '这是一个流式回复。');
  await app.evaluate(() => globalThis.finish());
  await page.getByText('第二段也已到达。').waitFor();
  await page.getByTitle('复制回复').waitFor();
  const body = await page.locator('.markdown').evaluate((el) => {
    const { fontSize, lineHeight, fontFamily } = getComputedStyle(el);
    return { fontSize, lineHeight, fontFamily };
  });
  assert.equal(body.fontSize, '13px');
  assert.equal(body.lineHeight, '20px');
  assert.match(body.fontFamily, /Noto Sans SC/);
  assert.equal(await page.locator('.row.selected .thread').evaluate((el) => getComputedStyle(el).fontWeight), '500');
  await page.screenshot({ path: 'build/desktop-thread.png', scale: 'css' });
  await page.keyboard.press('Control+k');
  await page.getByLabel('搜索对话').fill('不存在的关键词');
  await page.getByText('没有匹配的对话').waitFor();
  await page.getByTitle('清空搜索').click();
  await page.getByTitle('深色外观').click();
  await page.locator('html.dark').waitFor();
  await page.screenshot({ path: 'build/desktop-dark.png', scale: 'css' });
  await page.getByTitle('浅色外观').click();
  await input.fill('这轮需要中止');
  await input.press('Enter');
  await page.getByTitle('停止生成').click();
  await page.getByText('已停止生成').waitFor();
  await app.close();
  page = await start();
  await page.getByText('请做一个流式输出测试', { exact: true }).click();
  await page.getByText('已停止生成').waitFor();
  await page.getByLabel('消息', { exact: true }).fill('下一轮');
  await page.getByLabel('消息', { exact: true }).press('Enter');
  await page.getByTitle('停止生成').waitFor();
  await page.locator('.markdown').last().getByText('流式回复').waitFor();
  const questions = await app.evaluate(() => globalThis.questions);
  assert.match(await app.evaluate(() => globalThis.identity), /Haharness.*deepseek-flash/);
  assert.equal(questions.length, 3);
  assert.ok(!questions.includes('这轮需要中止'));
  await app.evaluate(() => globalThis.finish());
  await page.locator('article').last().getByTitle('复制回复').waitFor();
  const box2 = page.getByLabel('消息', { exact: true });
  await box2.fill('草稿');
  const first = page.locator('article').first();
  await first.hover();
  await first.getByTitle('重新生成').click();
  await first.getByText(/移除后续 2 轮/).waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await first.getByText('取消', { exact: true }).click();
  await first.getByTitle('编辑消息').click();
  await first.getByText(/移除后续 2 轮/).waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 0);
  const editor = first.getByLabel('编辑问题');
  assert.equal(await editor.inputValue(), '请做一个流式输出测试');
  await editor.press('Shift+Enter');
  assert.ok((await editor.inputValue()).includes('\n'));
  await editor.press('Escape');
  await first.getByText('请做一个流式输出测试', { exact: true }).waitFor();
  assert.equal(await page.locator('article').count(), 3);
  await first.getByTitle('编辑消息').click();
  await page.getByLabel('编辑问题').fill('替换后的问题');
  await page.screenshot({ path: 'build/desktop-edit.png', scale: 'css' });
  await first.getByRole('button', { name: '发送', exact: true }).click();
  await page.locator('.markdown strong').waitFor();
  assert.equal(await page.locator('article').count(), 1);
  assert.equal(await box2.textContent(), '草稿');
  assert.deepEqual(await app.evaluate(() => globalThis.questions), ['替换后的问题']);
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('重新生成').click();
  // 此时主框中保留着「草稿」，运行中右下角应切换为追加箭头并显示动态圆点
  await page.getByTitle('追加到当前任务 (Enter)').waitFor();
  await page.getByRole('status', { name: '正在生成' }).waitFor();
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  assert.equal(await page.locator('article').count(), 1);
  await app.evaluate(() => { globalThis.failOnce = true; });
  await box2.press('Enter');
  await page.getByText(/HTTP 429/).waitFor();
  await page.getByText('重试', { exact: true }).click();
  await page.locator('article').last().locator('.markdown strong').waitFor();
  await page.getByTitle('停止生成').click();
  await page.getByText('继续生成', { exact: true }).click();
  await page.getByTitle('停止生成').waitFor();
  await page.locator('article').last().locator('.markdown strong').nth(1).waitFor();
  assert.equal((await app.evaluate(() => globalThis.questions)).at(-2), '这是一个**流式回复**。');
  await app.evaluate(() => globalThis.finish());
  await page.locator('article').last().getByTitle('重新生成').waitFor();
  assert.equal(await page.locator('article').count(), 2);
  await box2.fill('中断测试');
  await box2.press('Enter');
  await page.locator('article').last().locator('.markdown strong').waitFor();
  await app.close();
  page = await start();
  await page.getByTitle('替换后的问题').click();
  await page.getByText('上次生成已中断').waitFor();
  assert.equal(await page.locator('article').count(), 3);
  // CHAT-008: 意外中断重开后 run_trace 缺失，通过更多菜单回退复制脱敏诊断摘要
  await app.evaluate(({ clipboard }) => {
    const saved = clipboard.writeText;
    clipboard.writeText = async (s) => { globalThis.interruptedDiag = s; };
    globalThis.restoreInterruptedDiag = () => { clipboard.writeText = saved; };
  });
  try {
    const interruptedArt = page.locator('article').last();
    await interruptedArt.locator('.reply-actions .more-actions').click();
    await page.getByRole('menuitem', { name: '复制诊断信息' }).click();
    await interruptedArt.locator('.reply-actions .action-feedback').filter({ hasText: '已复制诊断摘要' }).waitFor();
    const parsed = JSON.parse(await app.evaluate(() => globalThis.interruptedDiag));
    assert.equal(parsed.summaryOnly, true);
    assert.equal(parsed.phase, 'cancelled');
    assert.doesNotMatch(JSON.stringify(parsed), /中断测试|流式回复/);
  } finally { await app.evaluate(() => globalThis.restoreInterruptedDiag()); }
  await page.getByText('继续生成', { exact: true }).click();
  await page.locator('article').last().locator('.markdown strong').nth(1).waitFor();
  await page.keyboard.press('Control+n');
  await page.locator('h1').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('管理对话').click();
  await page.getByLabel('对话名称').fill('新标题');
  await page.getByText('保存', { exact: true }).click();
  await page.getByTitle('新标题').waitFor();
  await page.getByTitle('管理对话').click();
  await page.getByText('删除', { exact: true }).click();
  await page.getByText('确认删除', { exact: true }).click();
  await page.getByText('暂无历史对话').waitFor();
  const web = page.getByRole('button', { name: '联网', exact: true });
  assert.equal(await web.getAttribute('aria-pressed'), 'false');
  assert.match(await web.getAttribute('title') ?? '', /仅本次发送.*计费/);
  await web.click();
  assert.equal(await web.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.web-hint').count(), 0);
  await page.getByLabel('消息', { exact: true }).fill('联网查询工具设计');
  await page.getByTitle('发送消息 (Enter)').click();
  await page.getByText('获得 1 个网页来源').waitFor();
  await page.locator('.markdown strong').waitFor();
  assert.equal(await web.getAttribute('aria-pressed'), 'false');
  await app.evaluate(() => globalThis.finish());
  await page.getByText(/工具调用 · 1 次/).click();
  await page.getByText(/网页来源 · 1/).click();
  await page.getByText(/example.org\/haharness/).waitFor();
  await page.getByTitle('复制网址').waitFor();
  await app.evaluate(({ clipboard }) => {
    const saved = clipboard.writeText;
    clipboard.writeText = async (s) => { globalThis.copiedUrl = s; };
    globalThis.restoreUrl = () => { clipboard.writeText = saved; };
  });
  try {
    await page.getByTitle('复制网址').click();
    await page.getByTitle('已复制').waitFor();
    assert.equal(await app.evaluate(() => globalThis.copiedUrl), 'https://example.org/haharness');
  } finally { await app.evaluate(() => globalThis.restoreUrl()); }
  await page.screenshot({ path: 'build/desktop-tools.png', scale: 'css' });
  await page.getByLabel('消息', { exact: true }).fill('普通追问');
  await page.getByTitle('发送消息 (Enter)').click();
  await page.locator('article').last().locator('.markdown strong').waitFor();
  assert.equal(await app.evaluate(() => globalThis.offeredWeb), false);
  await page.getByTitle('停止生成').click();
  await page.getByText('已停止生成').waitFor();
  await app.evaluate(() => { globalThis.pauseWeb = true; });
  await web.click();
  await page.getByLabel('消息', { exact: true }).fill('联网查询工具设计');
  await page.getByTitle('发送消息 (Enter)').click();
  const last = page.locator('article').last();
  await last.getByText('执行中').waitFor();
  await page.getByTitle('停止生成').click();
  await last.getByText('已停止生成').waitFor();
  assert.equal(await app.evaluate(() => globalThis.webStopped), true);
  await last.locator('.tool-log summary').click();
  await last.getByText('未完成', { exact: true }).waitFor();
  await app.evaluate(() => { globalThis.pauseWeb = false; });
  await page.keyboard.press('Control+n');
  await page.locator('h1').waitFor();
  await web.click();
  await page.getByLabel('消息', { exact: true }).fill('大家都喊我青禾，查一下工具设计。');
  await page.getByTitle('发送消息 (Enter)').click();
  await page.getByText('获得 1 个网页来源').waitFor();
  await page.locator('.markdown strong').waitFor();
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  await page.getByText(/工具调用 · 2 次/).click();
  await page.getByText(/网页来源 · 1/).click();
  await page.locator('.memory-event').getByText('查看').waitFor();
  await page.screenshot({ path: 'build/desktop-memory-tools.png', scale: 'css' });
  await page.locator('.memory-event').getByText('查看').click();
  await page.locator('.note-text', { hasText: /^大家都喊我青禾$/ }).waitFor();
  await page.getByText(/助手整理/).waitFor();
  await page.getByTitle('关闭设置').click();
  await page.getByText('撤销', { exact: true }).click();
  await page.getByText('已撤销', { exact: false }).waitFor();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByText('关于你 · 0').waitFor();
  await page.getByRole('button', { name: /添加背景/ }).click();
  await page.getByLabel('关于你类型').selectOption('nickname');
  await page.getByLabel('关于你内容').fill('叫我小竹');
  await page.locator('.note-edit').getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText(/手动维护/).waitFor();
  await page.screenshot({ path: 'build/desktop-memory-settings.png', scale: 'css' });
  await page.getByTitle('关闭设置').click();
  await page.getByTitle('深色外观').click();
  await page.locator('html.dark').waitFor();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByText('关于你 · 1').waitFor();
  await page.screenshot({ path: 'build/desktop-memory-dark.png', scale: 'css' });
  await page.getByTitle('关闭设置').click();
  await page.keyboard.press('Control+n');
  await page.locator('h1').waitFor();
  await page.getByLabel('消息', { exact: true }).fill('我是谁？');
  await page.getByTitle('发送消息 (Enter)').click();
  await page.locator('.markdown strong').waitFor();
  const messages = await app.evaluate(() => globalThis.questions);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /关于你（已保存的个人背景）.*叫我小竹[\s\S]*我是谁/);
  assert.doesNotMatch(messages[0], /青禾/);
  await app.evaluate(() => globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  await checkWorkspace(page, app, profile);
  await checkDocuments(page, app);
  await checkAgent(page, app);
  await app.close();
  page = await start();
  await page.getByTitle('查看归档').click();
  await page.getByTitle('阅读笔记').click();
  assert.equal(await page.getByLabel('消息', { exact: true }).textContent(), '保留的草稿');
  await page.getByTitle('对话选项').click();
  assert.ok(await page.getByLabel('置顶').isChecked());
  assert.ok(await page.getByLabel('归档').isChecked());
  assert.equal(await page.getByLabel('分组', {exact:true}).inputValue(), '读书');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByLabel('搜索对话').fill('找出花灯展台');
  await page.locator('.hit').first().click();
  await page.getByText('候选 5 · 已读 2 · 明确引用 1').waitFor();
  await page.locator('.revision-user .question').getByText('仅报告第一条号码，标明出处。').waitFor();
  await checkWhileWriting(page, app);
  await checkMentions(page,app);
  await checkComposerStability(page, app);
  await checkDiagnostics(page, app, profile);
  await checkSecondRoundDesktop(page, app);
  await checkThirdRoundDesktop(page, app);
  ({ page, app } = await checkRecoveryAttachmentOrder(page, app, profile, restart));
  await checkModelSelectionDesktop(page, app);
  await checkVisionDesktop(page, app);
  await checkMediaDesktop(page, app);
  await checkStage5Desktop(page, app);
  ({ page, app } = await checkMemory3Desktop(page, app, restart));
  await closeApp();
  await checkAccountDesktop();
  console.log('Electron offline smoke test passed');
  }
} finally {
  await closeApp();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}

async function checkMentions(page,app) {
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  const input=page.getByLabel('消息',{exact:true});
  assert.deepEqual(await page.evaluate(()=>window.chat.choices('记忆')),[]);
  assert.deepEqual(await page.evaluate(async()=> (await window.chat.choices()).map(c=>c.id)),['deep_research','manage.task']);
  assert.deepEqual(await page.evaluate(async()=> (await window.chat.choices('任务')).map(c=>c.id)),['manage.task']);
  await input.fill('请介绍 ');
  await page.keyboard.insertText('@Ta');
  await page.getByRole('option',{name:/Task/}).waitFor();
  await input.press('Enter');
  await input.locator('.mention').waitFor();
  await page.keyboard.insertText(' 能做什么，先别执行');
  await input.press('Enter');
  await page.locator('.question .mention').waitFor();
  await page.locator('.markdown strong').waitFor();
  assert.equal(await app.evaluate(()=>globalThis.offeredWeb),false);
  await app.evaluate(()=>globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  assert.equal(await page.locator('.task-panel').count(),0);
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input.fill('请用');
  await page.keyboard.insertText('@深度');
  await input.press('Escape');
  await input.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));
  await input.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter',isComposing:true})));
  await input.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
  await page.getByRole('option',{name:/深度研究/}).waitFor();
  await input.press('Escape');
  assert.equal(await input.textContent(),'请用@深度');
  assert.equal(await input.locator('.mention').count(),0);
  await input.fill('请用');
  await page.keyboard.insertText('@深度');
  await page.getByRole('option',{name:/深度研究/}).waitFor();
  await input.press('Enter');
  await input.locator('.mention').waitFor();
  await input.press('Backspace');
  assert.equal(await input.textContent(),'请用');
  await input.press('Control+z');
  await input.locator('.mention').waitFor();
  await page.keyboard.insertText('检查这个结论');
  assert.equal(await input.textContent(),'请用深度研究检查这个结论');
  await page.screenshot({path:'build/research-inline.png',scale:'css'});
  await input.press('Enter');
  await page.locator('.question .mention').waitFor();
  await page.locator('.markdown strong').waitFor();
  assert.ok(await app.evaluate(()=>globalThis.offeredWeb));
  await app.evaluate(()=>globalThis.finish());
  await page.getByTitle('复制回复').waitFor();
  assert.equal(await page.locator('.research-progress').count(),0);
  await input.fill('研究测试申请');
  await input.press('Enter');
  await page.getByText('允许本次任务').waitFor();
  await page.screenshot({path:'build/research-approval.png',scale:'css'});
  await page.getByText('允许本次任务').click();
  await page.locator('.markdown strong').nth(1).waitFor();
  assert.ok(await app.evaluate(()=>globalThis.offeredWeb));
  await app.evaluate(()=>globalThis.finish());
  await page.getByTitle('复制回复').nth(1).waitFor();
  await input.fill('普通文字');
  await input.evaluate(el=>{
    const data=new DataTransfer();
    data.setData('text/plain','@深度研究');
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  });
  assert.equal(await input.locator('.mention').count(),0);
  await input.press('Enter');
  await page.locator('.markdown strong').nth(2).waitFor();
  assert.equal(await app.evaluate(()=>globalThis.offeredWeb),false);
  await app.evaluate(()=>globalThis.finish());
  await page.getByTitle('复制回复').nth(2).waitFor();
  await input.fill('研究测试申请');
  await input.press('Enter');
  await page.getByText('允许本次任务').waitFor();
  await page.getByRole('button',{name:'拒绝',exact:true}).click();
  await page.locator('.markdown strong').nth(3).waitFor();
  assert.equal(await app.evaluate(()=>globalThis.offeredWeb),false);
  if(!await page.locator('html.dark').count())await page.getByTitle('深色外观').click();
  await input.fill('请核对');
  await input.press('ArrowLeft');
  await input.press('ArrowLeft');
  await page.getByTitle('添加文件或提及').click();
  await page.getByRole('option',{name:/深度研究/}).waitFor();
  await page.screenshot({path:'build/research-menu.png',scale:'css'});
  await page.getByRole('option',{name:/深度研究/}).click();
  await input.locator('.mention').waitFor();
  assert.equal(await input.textContent(),'请深度研究核对');
  await page.getByTitle('本轮成功后自动发送').click();
  await page.getByText('撤回到草稿').waitFor();
  await app.evaluate(()=>globalThis.finish());
  await page.locator('.question .mention').nth(1).waitFor();
  await page.locator('.markdown strong').nth(4).waitFor();
  assert.ok(await app.evaluate(()=>globalThis.offeredWeb));
  await app.evaluate(()=>globalThis.finish());
  await page.getByTitle('复制回复').nth(4).waitFor();
  assert.equal(await page.locator('.research-progress').count(),0);
  await page.keyboard.insertText('@深度');
  await page.getByRole('option',{name:/深度研究/}).waitFor();
  await input.press('Tab');
  await page.keyboard.insertText('联网查询工具设计');
  await input.press('Enter');
  await page.locator('.markdown strong').nth(5).waitFor();
  await page.locator('.research-progress').getByText(/网页来源 1/).waitFor();
  await app.evaluate(()=>globalThis.finish());
  await page.getByTitle('复制回复').nth(5).waitFor();
  await input.fill('下一条');
  await input.press('Shift+Enter');
  await page.keyboard.insertText('@深度');
  await page.getByRole('option',{name:/深度研究/}).waitFor();
  await input.press('Enter');
  await input.locator('.mention').waitFor();
  await page.screenshot({path:'build/research-dark.png',scale:'css'});
  await page.setViewportSize({width:1100,height:760});
  await page.reload();
  await page.locator('.prompt').waitFor();
  await page.getByTitle('请用@深度研究检查这个结论').first().click();
  assert.equal(await input.textContent(),'下一条\n@深度研究');
  assert.equal(await input.locator('.mention').count(),0);
}
