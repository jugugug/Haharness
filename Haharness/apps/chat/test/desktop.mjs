import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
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
    globalThis.fetch = async (_, { body, signal }) => {
      const { messages, stream } = JSON.parse(body);
      if (!stream) throw new Error('expected stream');
      globalThis.questions = messages.map((message) => message.content);
      return new Response(new ReadableStream({
        start(controller) {
          function write(content, finish_reason = null) {
            const chunk = { model: 'offline', choices: [{ delta: { content }, finish_reason }] };
            controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(chunk) + '\n\n'));
          }
          write('这是一个**流式回复**。');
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

try {
  let page = await start();
  assert.equal(await page.locator('.intro').innerText(), 'Haharness');
  assert.equal(await page.locator('.intro svg, .brand svg').count(), 0);
  await page.screenshot({ path: 'build/desktop-home.png', scale: 'css' });
  const divider = page.getByRole('separator');
  const box = await divider.boundingBox();
  await page.mouse.move(box.x + 4, 200);
  await page.mouse.down();
  await page.mouse.move(320, 200);
  await page.mouse.up();
  assert.equal(await divider.getAttribute('aria-valuenow'), '320');
  await page.getByTitle('隐藏侧栏', { exact: false }).click();
  await page.locator('aside').waitFor({ state: 'detached' });
  await page.getByTitle('显示侧栏', { exact: false }).click();
  assert.equal(await divider.getAttribute('aria-valuenow'), '320');

  const input = page.locator('textarea');
  await input.fill('请做一个流式输出测试');
  await input.press('Enter');
  await page.locator('.markdown strong').waitFor();
  assert.equal(await page.locator('.markdown').innerText(), '这是一个流式回复。');
  await app.evaluate(() => globalThis.finish());
  await page.getByText('第二段也已到达。').waitFor();
  await page.getByTitle('复制回复').waitFor();
  assert.equal(await page.locator('.author svg').count(), 0);
  await page.screenshot({ path: 'build/desktop-thread.png', scale: 'css' });
  await page.keyboard.press('Control+k');
  await page.getByLabel('搜索对话').fill('不存在的关键词');
  await page.getByText('没有匹配的对话').waitFor();
  await page.getByTitle('清空搜索').click();
  await page.getByText('深色外观').click();
  await page.locator('html.dark').waitFor();
  await page.screenshot({ path: 'build/desktop-dark.png', scale: 'css' });
  await page.getByText('浅色外观').click();
  await input.fill('这轮需要中止');
  await input.press('Enter');
  await page.getByTitle('停止生成').click();
  await page.getByText('已停止生成').waitFor();
  await app.close();
  page = await start();
  await page.getByText('请做一个流式输出测试', { exact: true }).click();
  await page.getByText('已停止生成').waitFor();
  await page.locator('textarea').fill('下一轮');
  await page.locator('textarea').press('Enter');
  await page.getByTitle('停止生成').waitFor();
  await page.locator('.markdown').last().getByText('流式回复').waitFor();
  const questions = await app.evaluate(() => globalThis.questions);
  assert.equal(questions.length, 3);
  assert.ok(!questions.includes('这轮需要中止'));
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
  console.log('Electron offline smoke test passed');
} finally {
  if (app?.process().exitCode === null) await app.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
