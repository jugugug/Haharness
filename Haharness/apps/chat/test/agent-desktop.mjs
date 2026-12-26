import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sqliteMemory } from '@haharness/memory';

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
            return response('', [['recall_read', { ref: 'r1' }]]);
          return response('已按补充要求核对。');
        }
        if (results.length < 7 && !messages.some(m => m.content?.includes('以下是工具返回的参考数据')))
          return response('', [['recall_search', { scope: 'history', limit: 1, offset: results.length }]]);
        if (results.length === 7) return response('<｜｜DSML');
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      }
      if (stage === 'recover' || stage === 'double-failure') {
        if (messages.some(m => m.content?.includes('以下是工具返回的参考数据')))
          return response(stage === 'recover' ? '已恢复并整理展台记录。' : '<｜｜DSML');
        if (!results.length) return response('', [['history_search', { query: '测试花灯展台', limit: 3 }]]);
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
    for (const [i, name] of ['青松', '白桦', '星舟', '南山', '北岸'].entries()) {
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
  // CHAT-007: 移除输入框上方运行控制栏、阶段文字、步数、暂停、补充要求按钮及第二输入框
  assert.equal(await page.locator('.run-bar').count(), 0);
  assert.equal(await page.getByRole('button', { name: '补充要求' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '暂停' }).count(), 0);
  assert.equal(await page.getByLabel('本轮补充要求').count(), 0);
  // 仅右下角一个停止入口
  assert.equal(await page.getByTitle('停止生成').count(), 1);
  await page.screenshot({ path: 'build/task-running.png', scale: 'css' });

  // 折叠与展开任务面板，确认折叠时可见当前步骤
  await page.locator('.task-panel > summary').click();
  await page.locator('.task-panel .task-active-step').waitFor();
  await page.locator('.task-panel > summary').click();

  // 底层暂停能力保留（通过 IPC 验证 pause / resume 语义）
  const activeRun = await page.evaluate(async () => {
    const list = await window.chat.list();
    const target = list.find((t) => t.messages.at(-1)?.status === 'generating');
    return { id: target.id, run: target.messages.at(-1).run.id };
  });
  await page.evaluate(({ id, run }) => window.chat.control(id, run, { type: 'pause' }), activeRun);
  await page.locator('.task-panel').getByText('已暂停').waitFor();

  // 在唯一主输入框直接输入并追加到当前任务
  await input.fill('仅报告第一条号码，标明出处。');
  await page.getByTitle('追加到当前任务 (Enter)').waitFor();
  await page.screenshot({ path: 'build/desktop-intervene.png', scale: 'css' });
  await input.press('Enter');
  // 追加成功后主框清空、右下角恢复停止方块，右侧出现用户追加气泡且无旧通栏
  await page.getByTitle('停止生成').waitFor();
  await page.locator('.revision-user .question').getByText('仅报告第一条号码，标明出处。').waitFor();
  assert.equal(await page.locator('.addition').count(), 0);
  assert.equal(await page.getByText('已提交给模型').count(), 0);

  // 暂停期间旧步骤返回后不启动下一步
  await app.evaluate(() => globalThis.releaseStep());
  await page.waitForTimeout(120);
  assert.equal(await app.evaluate(() => globalThis.steps), 2);
  // 写下一轮草稿，解除底层暂停后完成任务，验证草稿保留
  await input.fill('这是下一轮的草稿');
  await page.evaluate(({ id, run }) => window.chat.control(id, run, { type: 'resume' }), activeRun);
  await page.getByTitle('复制回复').waitFor();
  assert.equal(await app.evaluate(() => globalThis.found), 5);
  assert.doesNotMatch(await page.locator('article').innerText(), /已经过时|call-|history_read/);
  assert.equal(await input.textContent(), '这是下一轮的草稿');
  await input.fill('');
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

  // 自动恢复中直接在主框追加要求中断恢复并完成任务
  await app.evaluate(() => { globalThis.stage = 'late-revision'; });
  await start('浏览之前的展台记录');
  await page.getByText('保留结果，重新整理').waitFor();
  await input.fill('只核对青松区');
  await input.press('Enter');
  await page.getByText('已按补充要求核对。').waitFor();
  await page.locator('.run-log summary').first().click();
  await page.getByText('恢复已被新要求中断').waitFor();
  await page.getByText('修订 1', { exact: true }).waitFor();
  await page.getByText('回看原文', { exact: true }).waitFor();
  await page.locator('.revision-row').last().scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'build/revision-budget.png', scale: 'css' });

  // 双次失败：通过「更多（···）」菜单复制诊断信息（无常驻长文字诊断按钮）
  await app.evaluate(() => { globalThis.stage = 'double-failure'; });
  await start('请回顾展台编号');
  await page.locator('.reply-actions .more-actions').waitFor();
  assert.equal(await page.locator('.reply-actions').getByText('复制诊断信息').count(), 0);
  await page.locator('.run-log summary').first().click();
  await page.getByText('调用格式异常，未执行该请求').waitFor();
  assert.doesNotMatch(await page.locator('article').innerText(), /DSML/);
  assert.equal(await button('继续生成').count(), 0);
  await page.screenshot({ path: 'build/recovery-failed.png', scale: 'css' });
  await app.evaluate(() => { globalThis.stage = 'resume-task'; });
  await app.evaluate(({ clipboard }) => {
    const original = clipboard.writeText;
    clipboard.writeText = async s => { globalThis.diagnostic = s; };
    globalThis.undoDiagnostic = () => { clipboard.writeText = original; };
  });
  try {
    await page.locator('.reply-actions .more-actions').click();
    await page.getByRole('menuitem', { name: '复制诊断信息' }).click();
    await page.getByText('已复制诊断信息', { exact: true }).waitFor();
    const diagnostic = await app.evaluate(() => globalThis.diagnostic);
    assert.match(diagnostic, /MODEL_PROTOCOL_INVALID/);
    assert.doesNotMatch(diagnostic, /DSML|展台|核验号码/);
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
  await page.screenshot({ path: 'build/recovery-success.png', scale: 'css' });
}

// CHAT-008: 回答操作栏顺序、更多菜单、全状态诊断复制、摘要回退、旧消息无菜单、失败路径与明暗窄窗检查。
export async function checkDiagnostics(page, app, profile) {
  const input = page.getByLabel('消息', { exact: true });
  await app.evaluate(() => {
    globalThis.diagMode = 'normal';
    globalThis.fetch = async (_, { body, signal }) => {
      const { messages, thinking } = JSON.parse(body);
      const mode = globalThis.diagMode;
      const results = messages.filter((m) => m.role === 'tool');
      const emit = (delta, finish_reason) =>
        new Response('data: ' + JSON.stringify({ model: 'mock', choices: [{ delta, finish_reason }] }) + '\n\ndata: [DONE]\n\n');
      if (mode === 'four-tools') {
        if (results.length < 4) {
          return emit({ tool_calls: [{ index: 0, id: 'ft-' + results.length, type: 'function',
            function: { name: 'task_manage', arguments: JSON.stringify(results.length === 0
              ? { action: 'create', title: '四步验证', steps: '一|二|三' }
              : { action: 'update', complete: 's' + results.length }) } }] }, 'tool_calls');
        }
        return emit({ content: '四次工具正常完成正文-SECRET-BODY' }, 'stop');
      }
      if (mode === 'truncate') {
        return new Response(
          'data: ' + JSON.stringify({ model: 'mock', choices: [{ delta: { content: '截断前半段' }, finish_reason: null }] }) + '\n\n' +
          'data: ' + JSON.stringify({ model: 'mock', choices: [{ delta: {}, finish_reason: 'length' }] }) + '\n\ndata: [DONE]\n\n',
        );
      }
      if (mode === 'error-once') {
        globalThis.diagMode = 'normal';
        return new Response('', { status: 429 });
      }
      if (mode === 'hang') {
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({
              model: 'mock', choices: [{ delta: { content: '将被停止的正文' }, finish_reason: null }],
            }) + '\n\n'));
            signal.addEventListener('abort', () => controller.error(new Error('aborted')));
          },
        }));
      }
      const chunks = [];
      if (thinking?.type === 'enabled') {
        chunks.push('data: ' + JSON.stringify({ model: 'mock', choices: [{ delta: { reasoning_content: 'secret-thought' }, finish_reason: null }] }) + '\n\n');
      }
      chunks.push('data: ' + JSON.stringify({ model: 'mock', choices: [{ delta: { content: '普通完成回复-SECRET-REPLY' }, finish_reason: 'stop' }] }) + '\n\n');
      chunks.push('data: [DONE]\n\n');
      return new Response(chunks.join(''));
    };
  });

  // 使用受控剪贴板替身记录诊断写入（不影响系统剪贴板）
  await app.evaluate(({ clipboard }) => {
    const saved = clipboard.writeText;
    globalThis.diagCopied = [];
    globalThis.diagFailCopy = false;
    clipboard.writeText = async (s) => {
      if (globalThis.diagFailCopy) throw new Error('clipboard denied');
      globalThis.diagCopied.push(s);
    };
    globalThis.restoreDiagClip = () => { clipboard.writeText = saved; };
  });

  const openAndCopyDiag = async (article, expectedFeedback) => {
    const more = article.locator('.reply-actions .more-actions');
    await more.scrollIntoViewIfNeeded();
    await more.click();
    const menu = page.locator('.reply-menu');
    await menu.waitFor();
    // 菜单完全处于视口内且只有「复制诊断信息」一项
    assert.equal(await menu.getByRole('menuitem').count(), 1);
    const inside = await menu.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1;
    });
    assert.ok(inside, '更多菜单不应超出视口');
    await menu.getByRole('menuitem', { name: '复制诊断信息' }).click();
    await article.locator('.reply-actions .action-feedback').filter({ hasText: expectedFeedback }).waitFor();
    return app.evaluate(() => globalThis.diagCopied.at(-1));
  };

  try {
    // 1. 普通聊天：底部按钮严格依次为 复制回复、重新生成、更多（···），无常驻诊断长文字
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await input.fill('普通测试提问-SECRET-PROMPT');
    await input.press('Enter');
    const a1 = page.locator('article').nth(0);
    await a1.getByTitle('复制回复').waitFor();
    const titles = await a1.locator('.reply-actions > button').evaluateAll((btns) => btns.map((b) => b.title));
    assert.deepEqual(titles, ['复制回复', '重新生成', '更多操作']);
    assert.equal(await a1.locator('.reply-actions').getByText('复制诊断信息').count(), 0);
    const diagNormal = JSON.parse(await openAndCopyDiag(a1, '已复制诊断信息'));
    assert.equal(diagNormal.phase, 'completed');
    assert.ok(diagNormal.id && Array.isArray(diagNormal.trace));
    assert.doesNotMatch(JSON.stringify(diagNormal), /SECRET-PROMPT|SECRET-REPLY|offline-test/);

    // 2. 正常完成四次工具调用（CHAT-008 原复现用例）且无修订，也有稳定菜单入口
    await app.evaluate(() => { globalThis.diagMode = 'four-tools'; });
    await input.fill('四步工具正常完成测试');
    await input.press('Enter');
    const a2 = page.locator('article').nth(1);
    await a2.getByText('四次工具正常完成正文-SECRET-BODY').waitFor();
    const diagTools = JSON.parse(await openAndCopyDiag(a2, '已复制诊断信息'));
    assert.equal(diagTools.phase, 'completed');
    assert.ok(diagTools.trace.filter((e) => e.kind === 'tool').length === 4);
    assert.doesNotMatch(JSON.stringify(diagTools), /SECRET-BODY|四步验证/);

    // 3. 深度思考正常完成
    await app.evaluate(() => { globalThis.diagMode = 'normal'; });
    await page.getByRole('button', { name: '深度思考', exact: true }).click();
    await input.fill('深度思考测试');
    await input.press('Enter');
    const a3 = page.locator('article').nth(2);
    await a3.getByTitle('复制回复').waitFor();
    const diagThink = JSON.parse(await openAndCopyDiag(a3, '已复制诊断信息'));
    assert.equal(diagThink.phase, 'completed');
    assert.doesNotMatch(JSON.stringify(diagThink), /secret-thought/);

    // 4. 主动停止 & 截断均保留各自操作按钮且支持诊断菜单
    await app.evaluate(() => { globalThis.diagMode = 'hang'; });
    await input.fill('测试主动停止');
    await input.press('Enter');
    const a4 = page.locator('article').nth(3);
    await a4.getByText('将被停止的正文').waitFor();
    await page.getByTitle('停止生成').click();
    await a4.getByText('已停止生成').waitFor();
    await a4.getByRole('button', { name: '继续生成' }).waitFor();
    const diagStopped = JSON.parse(await openAndCopyDiag(a4, '已复制诊断信息'));
    assert.equal(diagStopped.failure, 'USER_CANCELLED');

    await app.evaluate(() => { globalThis.diagMode = 'truncate'; });
    await input.fill('测试截断状态');
    await input.press('Enter');
    const a5 = page.locator('article').nth(4);
    await a5.getByRole('button', { name: '继续生成' }).waitFor();
    const diagTrunc = JSON.parse(await openAndCopyDiag(a5, '已复制诊断信息'));
    assert.equal(diagTrunc.failure, 'MODEL_TRUNCATED');

    // 5. 报错后重试：核对重试前后运行 ID 切换
    await app.evaluate(() => { globalThis.diagMode = 'error-once'; });
    await input.fill('测试报错与重试');
    await input.press('Enter');
    const a6 = page.locator('article').nth(5);
    await a6.getByText(/HTTP 429/).waitFor();
    const diagErr = JSON.parse(await openAndCopyDiag(a6, '已复制诊断信息'));
    assert.equal(diagErr.failure, 'MODEL_RATE_LIMIT');
    await a6.getByRole('button', { name: '重试', exact: true }).click();
    await a6.getByText('普通完成回复-SECRET-REPLY').waitFor();
    const diagRetried = JSON.parse(await openAndCopyDiag(a6, '已复制诊断信息'));
    assert.notEqual(diagRetried.id, diagErr.id);
    assert.equal(diagRetried.phase, 'completed');

    // 6. 模拟完整诊断记录过期（> 14 天）+ 注入无 run 的旧消息
    const dbFile = join(profile, 'chats.sqlite');
    const sql = new DatabaseSync(dbFile);
    try {
      // 将第一条的 run_trace 标记为 15 天前（过期）
      sql.prepare('UPDATE run_trace SET started = ? WHERE id = ?').run(Date.now() - 15 * 86400000, diagNormal.id);
      // 注入一条旧版无 run 的历史会话
      const legacyStore = sqliteMemory(sql, 'chat');
      const legacyId = '11111111-1111-4111-8111-111111111111';
      legacyStore.change([
        { put: { scope: legacyId, id: 'title', kind: 'thread', source: 'desktop', text: '旧无记录会话', metadata: {} }, at: Date.now() + 1000 },
        { put: { scope: legacyId, id: '22222222-2222-4222-8222-222222222222', kind: 'message', source: 'desktop', text: '旧问题',
          metadata: { parent: null, role: 'user', created: 1, status: 'complete' } }, at: 1 },
        { put: { scope: legacyId, id: '33333333-3333-4333-8333-333333333333', kind: 'message', source: 'desktop', text: '旧回答无run字段',
          metadata: { parent: '22222222-2222-4222-8222-222222222222', role: 'assistant', created: 2, status: 'complete' } }, at: 2 },
      ]);
    } finally { sql.close(); }

    // 过期后点击「复制诊断信息」应降级为「已复制诊断摘要」
    const diagFallback = JSON.parse(await openAndCopyDiag(a1, '已复制诊断摘要'));
    assert.equal(diagFallback.summaryOnly, true);
    assert.equal(diagFallback.id, diagNormal.id);
    assert.doesNotMatch(JSON.stringify(diagFallback), /SECRET-PROMPT|SECRET-REPLY/);

    // 7. 暗色主题 + 600x480 窄窗下检查菜单可见与复制失败路径
    await page.setViewportSize({ width: 600, height: 480 });
    await page.getByTitle('深色外观').click();
    await page.locator('html.dark').waitFor();
    await a6.locator('.reply-actions .more-actions').scrollIntoViewIfNeeded();
    await a6.locator('.reply-actions .more-actions').click();
    await page.locator('.reply-menu').waitFor();
    await page.screenshot({ path: 'build/chat008-menu-dark-narrow.png', scale: 'css' });
    await app.evaluate(() => { globalThis.diagFailCopy = true; });
    await page.getByRole('menuitem', { name: '复制诊断信息' }).click();
    await a6.locator('.reply-actions .action-feedback.error').filter({ hasText: '复制诊断信息失败' }).waitFor();
    await app.evaluate(() => { globalThis.diagFailCopy = false; });

    // 8. 重载后检查旧版无 run 消息不显示空菜单
    await page.setViewportSize({ width: 1220, height: 810 });
    await page.getByTitle('浅色外观').click();
    await page.reload();
    await page.locator('.prompt').waitFor();
    await page.getByTitle('旧无记录会话').click();
    await page.getByText('旧回答无run字段').waitFor();
    assert.equal(await page.locator('.reply-actions .more-actions').count(), 0);
  } finally {
    await app.evaluate(() => globalThis.restoreDiagClip());
  }
}
