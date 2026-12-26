import assert from 'node:assert/strict';

// 固定模型与网络边界，仍通过 Electron、IPC、Chat、Loop、Tools 和真实 SQLite 执行。
export async function checkAgent(page, app) {
  await app.evaluate(() => {
    globalThis.stage = 'seed';
    globalThis.fetch = async (_, { body, signal }) => {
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
      if (stage === 'late-revision') {
        if (JSON.stringify(messages).includes('只核对青松区')) {
          if (!results.some(m => JSON.parse(m.content).data?.content))
            return response('', [['recall_read',{ref:'r1'}]]);
          return response('已按补充要求核对。');
        }
        if (results.length < 7 && !messages.some(m=>m.content?.includes('以下是工具返回的参考数据')))
          return response('', [['recall_search',{scope:'history',limit:1,offset:results.length}]]);
        if (results.length === 7) return response('<｜｜DSML');
        return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)));
      }
      if (stage === 'recover' || stage === 'double-failure') {
        if (messages.some(m => m.content?.includes('以下是工具返回的参考数据')))
          return response(stage === 'recover' ? '已恢复并整理展台记录。' : '<｜｜DSML');
        if (!results.length) return response('', [['history_search',{ query:'测试花灯展台', limit:3 }]]);
        return response('<｜｜DSML');
      }
      if (stage === 'resume-task') return response(JSON.stringify(messages).includes('来源摘录') ? '已从来源恢复。' : '缺少来源');
      if (stage === 'seed') return response('已收到。');
      if (stage === 'forget') {
        if (!results.length) return response('', [['memory_search', { query: '小竹' }]]);
        if (results.length === 1) return response('', [['memory_forget', { ref: 'r1' }]]);
        return response(JSON.parse(results[1].content).status === 'success' ? '已按确认删除。' : '未删除，原记录仍保留。');
      }
      if (stage === 'unresolved') {
        if (!results.length) {
          return response('', [['task_manage', {
            action: 'create',
            title: '核对两份活动安排（长标题与多步骤检查）',
            steps: '提取甲场和乙场各自完整的起止时间区段|对比两份安排是否存在重叠时段并计算冲突分钟数|整理可供选择的调整建议方案',
            start: '1',
          }]]);
        }
        return response('甲场 9:00–10:00 与乙场 9:40–10:30 重叠 20 分钟，这里直接汇报结论。');
      }
      if (stage === 'stop-task') {
        if (!results.length) {
          return response('', [['task_manage', {
            action: 'create',
            title: '待停止的多步工作',
            steps: '先做第一步|再做第二步',
            start: '1',
          }]]);
        }
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      }
      globalThis.steps = (globalThis.steps || 0) + 1;
      if (!results.length) return response('', [['task_manage', { action: 'create', title: '核对花灯展台记录', steps: '检索展台记录|阅读两条原文|核对号码', start: '1' }]]);
      if (results.length === 1) {
        if (!JSON.stringify(messages).includes('仅报告第一条号码')) {
          await new Promise((resolve) => { globalThis.releaseStep = resolve; });
          return response('已经过时的回答');
        }
        return response('', [
          ['task_manage', { action: 'update', complete: 's1', start: 's2' }],
          ['history_search', { query: '测试花灯展台' }],
        ]);
      }
      if (results.length === 3) {
        const items = JSON.parse(results[2].content).data.items;
        globalThis.found = items.length;
        return response('', [
          ['task_manage', { action: 'update', complete: 's2', start: 's3' }],
          ...items.slice(0, 2).map(({ ref }) => ['history_read', { ref }]),
        ]);
      }
      if (results.length === 6) return response('', [['task_manage', { action: 'update', complete: 's3' }]]);
      const first = JSON.parse(results[4].content).data.content.match(/号码为 (\d+)/);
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
  await page.locator('.task-panel').getByText(/已完成 0\/3/).waitFor();
  await page.locator('.task-panel').getByText('进行中', { exact: true }).waitFor();
  await page.getByText('第 2 步', { exact: true }).waitFor();
  await page.screenshot({ path: 'build/task-running.png', scale: 'css' });
  await input.fill('这是下一轮的草稿');
  // 折叠与展开任务面板，确认不夺取草稿输入内容且折叠时可见进度
  await page.locator('.task-panel > summary').click();
  await page.locator('.task-panel .task-active-step').waitFor();
  await page.locator('.task-panel > summary').click();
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
  assert.equal(await input.textContent(), '这是下一轮的草稿');
  assert.ok(!await page.locator('.run-log').evaluate((el) => el.open));
  assert.ok(!await page.locator('.task-panel').evaluate((el) => el.open));
  await page.getByText('候选 5 · 已读 2 · 明确引用 1').click();
  assert.equal(await page.locator('.evidence-row').count(), 5);
  await page.screenshot({ path: 'build/desktop-evidence.png', scale: 'css' });
  await page.locator('.task-panel > summary').first().click();
  await page.locator('.task-panel').getByText(/已完成 3\/3/).waitFor();
  await page.locator('.task-panel').evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await page.screenshot({ path: 'build/desktop-plan.png', scale: 'css' });
  await page.locator('.evidence-row .source').first().click();
  await page.locator('.question').filter({ hasText: '号码为' }).first().waitFor();
  // 复现 0/3 未结清 + 600x480 窄窗长步骤换行检查
  await app.evaluate(() => { globalThis.stage = 'unresolved'; });
  await start('核对活动安排时间冲突');
  await page.getByTitle('复制回复').waitFor();
  await page.locator('.task-panel').getByText('已完成 0/3').waitFor();
  await page.locator('.task-panel').getByText('回答已结束，步骤未结清').waitFor();
  assert.equal(await page.locator('.task-panel .tool-spin').count(), 0);
  await page.setViewportSize({ width: 600, height: 480 });
  assert.ok(await page.locator('.task-panel').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.screenshot({ path: 'build/task-unresolved.png', scale: 'css' });
  // 验证用户停止运行与清单取消区分，且不遗留进行中动画
  await app.evaluate(() => { globalThis.stage = 'stop-task'; });
  await start('执行待停止的任务');
  await page.locator('.task-panel').getByText('待停止的多步工作').waitFor();
  await page.getByTitle('停止生成').click();
  await page.locator('.task-panel > summary').getByText('已停止运行').waitFor();
  assert.equal(await page.locator('.task-panel .task-step.current').count(), 0);
  await page.setViewportSize({ width: 1220, height: 810 });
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
  await app.evaluate(() => { globalThis.stage = 'late-revision'; });
  await start('浏览之前的展台记录');
  await page.getByText('第 9 步',{exact:true}).waitFor();
  await button('补充要求').click();
  await page.getByLabel('本轮补充要求').fill('只核对青松区');
  await button('应用到本轮').click();
  await page.getByText('已按补充要求核对。').waitFor();
  await page.locator('.run-log summary').first().click();
  await page.getByText('恢复已被新要求中断').waitFor();
  await page.getByText('修订 1',{exact:true}).waitFor();
  await page.getByText('回看原文',{exact:true}).waitFor();
  await page.locator('.revision-row').last().scrollIntoViewIfNeeded();
  await page.screenshot({path:'build/revision-budget.png',scale:'css'});
  await app.evaluate(() => { globalThis.stage = 'double-failure'; });
  await start('请回顾展台编号');
  await page.getByTitle('复制诊断信息').waitFor();
  await page.locator('.run-log summary').first().click();
  await page.getByText('调用格式异常，未执行该请求').waitFor();
  assert.doesNotMatch(await page.locator('article').innerText(), /DSML/);
  assert.equal(await button('继续生成').count(),0);
  await page.screenshot({path:'build/recovery-failed.png',scale:'css'});
  await app.evaluate(() => { globalThis.stage = 'resume-task'; });
  await app.evaluate(({clipboard}) => {
    const original = clipboard.writeText;
    clipboard.writeText = async s => { globalThis.diagnostic = s; };
    globalThis.undoDiagnostic = () => { clipboard.writeText = original; };
  });
  try {
    await page.getByTitle('复制诊断信息').click();
    await page.getByTitle('已复制').waitFor();
    const diagnostic = await app.evaluate(() => globalThis.diagnostic);
    assert.match(diagnostic,/MODEL_PROTOCOL_INVALID/);
    assert.doesNotMatch(diagnostic,/DSML|展台|核验号码/);
  } finally { await app.evaluate(() => globalThis.undoDiagnostic()); }
  await button('继续任务').click();
  await page.getByText('已从来源恢复。').waitFor();
  await page.setViewportSize({ width: 1220, height: 810 });
  await page.getByTitle('浅色外观').click();
  await app.evaluate(() => { globalThis.stage = 'recover'; });
  await start('再次查看展台编号');
  await page.getByText('已恢复并整理展台记录。').waitFor();
  await page.locator('.run-log summary').first().click();
  await page.getByText('保留结果，重新整理').waitFor();
  await page.getByText(/上次查询还有后续页面/).waitFor();
  await page.screenshot({path:'build/recovery-success.png',scale:'css'});
}
