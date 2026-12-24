import assert from 'node:assert/strict';

// 固定模型与网络边界，仍通过 Electron、IPC、Chat、Loop、Tools 和真实 SQLite 执行。
export async function checkAgent(page, app) {
  await app.evaluate(() => {
    globalThis.stage = 'seed';
    globalThis.fetch = async (_, { body }) => {
      const { messages } = JSON.parse(body);
      const stage = globalThis.stage;
      const results = messages.filter((m) => m.role === 'tool');
      const response = (content, calls) => {
        const delta = calls ? { tool_calls: calls.map(([name, args], index) => ({
          index, id: 'call-' + results.length + '-' + index, type: 'function',
          function: { name, arguments: JSON.stringify(args) },
        })) } : { content };
        const event = { model: 'mock', choices: [{ delta, finish_reason: calls ? 'tool_calls' : 'stop' }] };
        return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n');
      };
      if (stage === 'seed') return response('已收到。');
      if (stage === 'forget') {
        if (!results.length) return response('', [['memory_search', { query: '小竹' }]]);
        if (results.length === 1) return response('', [['memory_forget', { ref: 'r1' }]]);
        return response(JSON.parse(results[1].content).status === 'success' ? '已按确认删除。' : '未删除，原记录仍保留。');
      }
      globalThis.steps = (globalThis.steps || 0) + 1;
      const plan = '检索展台记录|阅读两条原文|核对号码';
      if (!results.length) return response('', [['task_plan', { steps: plan, completed: 0 }]]);
      if (results.length === 1) {
        if (!JSON.stringify(messages).includes('仅报告第一条号码')) {
          await new Promise((resolve) => { globalThis.releaseStep = resolve; });
          return response('已经过时的回答');
        }
        return response('', [['history_search', { query: '测试花灯展台' }]]);
      }
      if (results.length === 2) {
        const items = JSON.parse(results[1].content).data.items;
        globalThis.found = items.length;
        return response('', items.slice(0, 2).map(({ ref }) => ['history_read', { ref }]));
      }
      if (results.length === 4) return response('', [['task_plan', { steps: plan, completed: 3 }]]);
      const first = JSON.parse(results[2].content).data.content.match(/号码为 (\d+)/);
      return response('第一条展台记录的核验号码是 **' + first[1] + '**【r1】。');
    };
  });
  await page.evaluate(async () => {
    const api = window.chat;
    await api.change((await api.notebook()).revision, { type: 'options', key: 'history', value: true });
    for (const [i, name] of ['青松','白桦','星舟','南山','北岸'].entries()) {
      await api.ask(crypto.randomUUID(), { type: 'send', question: '测试花灯展台 · ' + name + '区，号码为 ' + (151 + i * 4) });
    }
  });
  // 预置记录绕过 React 的运行入口。重新载入持久化的终态，避免把迟到事件当作新任务。
  await page.reload();
  await page.getByLabel('搜索对话').fill('测试花灯展台');
  await page.locator('.hit').first().waitFor();
  await page.getByLabel('搜索对话').clear();
  await page.getByTitle('查看归档').click();
  const button = (name) => page.getByRole('button', { name, exact: true });
  const input = page.getByLabel('消息', { exact: true });
  const start = async (question) => {
    await page.keyboard.press('Control+n');
    await page.locator('h1').waitFor();
    await input.fill(question);
    await input.press('Enter');
  };
  await start('即刻结束的请求');
  await page.getByTitle('复制回复').waitFor();
  assert.equal(await page.locator('.run-controls').count(), 0);
  await app.evaluate(() => { globalThis.stage = 'compare'; });
  await start('找出花灯展台的记录，核对前两条原文。');
  await page.getByText(/任务计划 · 0/).waitFor();
  await page.getByText('第 2 步', { exact: true }).waitFor();
  await input.fill('这是下一轮的草稿');
  await button('暂停').click();
  await button('继续任务').waitFor();
  await button('补充要求').click();
  await page.getByLabel('本轮补充要求').fill('仅报告第一条号码，标明出处。');
  await page.screenshot({ path: 'build/desktop-intervene.png', scale: 'css' });
  await button('应用到本轮').click();
  await page.getByText('等待下一步', { exact: true }).waitFor();
  await app.evaluate(() => globalThis.releaseStep());
  await page.waitForTimeout(120);
  assert.equal(await app.evaluate(() => globalThis.steps), 2);
  await button('继续任务').click();
  await page.getByTitle('复制回复').waitFor();
  assert.equal(await app.evaluate(() => globalThis.found), 5);
  assert.doesNotMatch(await page.locator('article').innerText(), /已经过时|call-|history_read/);
  assert.equal(await input.inputValue(), '这是下一轮的草稿');
  assert.ok(!await page.locator('.run-log').evaluate((el) => el.open));
  await page.getByText('候选 5 · 已读 2 · 明确引用 1').click();
  assert.equal(await page.locator('.evidence-row').count(), 5);
  await page.screenshot({ path: 'build/desktop-evidence.png', scale: 'css' });
  await page.locator('.run-log summary').first().click();
  await page.getByText(/任务计划 · 3/).waitFor();
  await page.locator('.run-log').evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await page.screenshot({ path: 'build/desktop-plan.png', scale: 'css' });
  await page.locator('.evidence-row .source').first().click();
  await page.locator('.question').filter({ hasText: '号码为' }).first().waitFor();
  await app.evaluate(() => { globalThis.stage = 'forget'; });
  for (const approve of [false, true]) {
    await start('请忘掉小竹这条记忆。');
    await page.locator('.approval p').filter({ hasText: '叫我小竹' }).waitFor();
    if (!approve) {
      await page.setViewportSize({ width: 720, height: 680 });
      await page.getByTitle('深色外观').click();
      await page.screenshot({ path: 'build/desktop-approval.png', scale: 'css' });
      assert.ok(await page.locator('.run-controls').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    }
    await button(approve ? '允许本次删除' : '拒绝').click();
    await page.getByTitle('复制回复').waitFor();
    const size = await page.evaluate(async () => (await window.chat.notebook()).notes.length);
    assert.equal(size, approve ? 0 : 1);
  }
  await page.setViewportSize({ width: 1220, height: 810 });
  await page.getByTitle('浅色外观').click();
}
