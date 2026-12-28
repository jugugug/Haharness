import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sqliteMemory } from '@haharness/memory';
import { card, labeledCard } from './fixtures.mjs';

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

  await page.evaluate(async () => {
    const s = await window.chat.notebook();
    await window.chat.change(s.revision, { type: 'save', section: 'memory', category: 'other', text: '叫我小竹' });
  });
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
    // 1. 普通聊天：底部按钮严格依次为 复制回复、朗读回答、重新生成、更多（···），无常驻诊断长文字
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await input.fill('普通测试提问-SECRET-PROMPT');
    await input.press('Enter');
    const a1 = page.locator('article').nth(0);
    await a1.getByTitle('复制回复').waitFor();
    const titles = await a1.locator('.reply-actions > button').evaluateAll((btns) => btns.map((b) => b.title));
    assert.deepEqual(titles, ['复制回复', '朗读回答', '重新生成', '更多操作']);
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
    await page.locator('.composer .model-picker-trigger').click();
    await page.locator('.model-popover').getByRole('radio', { name: '高', exact: true }).click();
    await page.keyboard.press('Escape');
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

// 第二轮修复（CHAT-011、CHAT-012、CHAT-013、CHAT-015、CHAT-016）的真实 Electron 交互回归。
export async function checkSecondRoundDesktop(page, app) {
  const input = page.getByLabel('消息', { exact: true });
  const webBtn = page.locator('.composer').getByRole('button', { name: '联网', exact: true });
  const pickerBtn = page.locator('.composer .model-picker-trigger');
  const setEffortOn = async (trigger, label) => {
    await trigger.click();
    await page.locator('.model-popover').getByRole('radio', { name: label, exact: true }).click();
    await page.keyboard.press('Escape');
    await page.locator('.model-popover').waitFor({ state: 'detached' });
  };

  await app.evaluate(() => {
    globalThis.r2Requests = [];
    globalThis.r2Hold = false;
    globalThis.r2HoldBeforeFirst = false;
    globalThis.r2FailNext = false;
    globalThis.r2StreamText = '流式初稿片段。';
    globalThis.r2Finish = null;
    globalThis.r2ReleaseFirst = null;
    globalThis.fetch = async (_, { body, signal }) => {
      const parsed = JSON.parse(body);
      const { messages, tools, thinking } = parsed;
      const toolNames = (tools || []).map((t) => t.function?.name || t.type);
      const userText = messages.filter((m) => m.role === 'user').map((m) =>
        typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n');
      globalThis.r2Requests.push({
        userText,
        toolNames,
        thinking: thinking?.type ?? 'disabled',
        allText: JSON.stringify(messages),
      });
      if (globalThis.r2FailNext) {
        globalThis.r2FailNext = false;
        return new Response('', { status: 429 });
      }
      if (!globalThis.r2Hold && !globalThis.r2HoldBeforeFirst) {
        const chunks = [];
        if (thinking?.type === 'enabled') {
          chunks.push('data: ' + JSON.stringify({ model: 'mock', choices: [{ delta: { reasoning_content: 'r2-thought' }, finish_reason: null }] }) + '\n\n');
        }
        chunks.push('data: ' + JSON.stringify({ model: 'mock', choices: [{ delta: { content: globalThis.r2StreamText }, finish_reason: 'stop' }] }) + '\n\n');
        chunks.push('data: [DONE]\n\n');
        return new Response(chunks.join(''));
      }
      return new Response(new ReadableStream({
        async start(controller) {
          const enc = new TextEncoder();
          const send = (delta, finish_reason = null) => {
            controller.enqueue(enc.encode('data: ' + JSON.stringify({ model: 'mock', choices: [{ delta, finish_reason }] }) + '\n\n'));
          };
          signal.addEventListener('abort', () => {
            try { controller.error(new Error('aborted')); } catch {}
          });
          if (globalThis.r2HoldBeforeFirst) {
            await new Promise((resolve) => { globalThis.r2ReleaseFirst = resolve; });
            if (signal.aborted) return;
          }
          if (thinking?.type === 'enabled') send({ reasoning_content: 'r2-thought' });
          send({ content: globalThis.r2StreamText });
          await new Promise((resolve) => { globalThis.r2Finish = resolve; });
          if (signal.aborted) return;
          send({ content: '\n\n收尾完成。' }, 'stop');
          controller.enqueue(enc.encode('data: [DONE]\n\n'));
          controller.close();
        },
      }));
    };
  });

  // === 1. CHAT-011 (桌面复选框取消「可用会话资料」-> 下一次真实请求不含旧文件与附件工具) ===
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await page.locator('input[type=file]').setInputFiles({
    name: 'fixture-r2.txt', mimeType: 'text/plain', buffer: Buffer.from('FIXTUREFILE-DESKTOP-11'),
  });
  await page.getByText(/将发送/).waitFor();
  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2StreamText = '首轮完成。'; });
  await input.fill('保存可复用文件');
  await input.press('Enter');
  await page.getByTitle('复制回复').waitFor();

  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = true; globalThis.r2StreamText = '正在分析旧文件。'; });
  await input.fill('继续纯文字追问');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('正在分析旧文件。').waitFor();
  const reqBeforeSkip = await app.evaluate(() => globalThis.r2Requests.at(-1));
  assert.match(reqBeforeSkip.userText, /FIXTUREFILE-DESKTOP-11/);
  assert.ok(reqBeforeSkip.toolNames.includes('attachment_list'));

  // 取消勾选「可用会话资料」，输入文字追加
  const reuseCheckbox = page.locator('.file-policy input[type=checkbox]');
  assert.ok(await reuseCheckbox.isChecked());
  await reuseCheckbox.uncheck();
  assert.ok(!await reuseCheckbox.isChecked());
  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2StreamText = '已按纯文字重新回答。'; });
  await input.fill('不看旧文件直接答');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('已按纯文字重新回答。').waitFor();
  const reqAfterSkip = await app.evaluate(() => globalThis.r2Requests.at(-1));
  assert.doesNotMatch(reqAfterSkip.userText, /FIXTUREFILE-DESKTOP-11/, 'CHAT-011: 取消可用会话资料后下一请求不得含旧文件原文');
  assert.ok(!reqAfterSkip.toolNames.includes('attachment_list'), 'CHAT-011: 不得继续提供 attachment_list');
  assert.ok(!reqAfterSkip.toolNames.includes('attachment_read'), 'CHAT-011: 不得继续提供 attachment_read');

  // === 2. CHAT-012 (排队冻结手动「联网」开关与排除旧文件，互不污染草稿与切换会话) ===
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = true; globalThis.r2StreamText = '带旧文件生成中。'; });
  await input.fill('开启第三轮任务');
  await input.press('Enter');
  await page.locator('article').nth(2).getByText('带旧文件生成中。').waitFor();

  // 手动打开「联网」并排队
  await webBtn.click();
  assert.equal(await webBtn.getAttribute('aria-pressed'), 'true');
  assert.ok(!await reuseCheckbox.isChecked());
  assert.ok(await reuseCheckbox.isDisabled());
  await input.fill('排队手动联网查询');
  await page.getByTitle('本轮成功后自动发送').click();
  await page.locator('.queue-card').getByText('排队手动联网查询').waitFor();
  await page.locator('.queue-card .queue-meta').getByText(/联网/).waitFor();
  // 排队后修改主框开关、写草稿并切换会话再切回，不得污染队列或草稿
  assert.equal(await webBtn.getAttribute('aria-pressed'), 'false');
  await input.fill('独立主草稿C12');
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await page.getByTitle('保存可复用文件').click();
  await page.locator('.queue-card').getByText('排队手动联网查询').waitFor();
  assert.equal(await input.textContent(), '独立主草稿C12');

  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2StreamText = '联网排队已执行。'; globalThis.r2Finish?.(); });
  await page.locator('article').nth(3).getByText('联网排队已执行。').waitFor();
  const queuedWebReqs = await app.evaluate(() => globalThis.r2Requests.filter((r) => r.userText.includes('排队手动联网查询')));
  assert.equal(queuedWebReqs.length, 1, 'CHAT-012: 排队手动联网项应恰好自动发一次');
  assert.ok(queuedWebReqs[0].toolNames.includes('web_search'), 'CHAT-012: 自动发送请求应包含 web_search 工具');
  assert.doesNotMatch(queuedWebReqs[0].userText, /FIXTUREFILE-DESKTOP-11/, 'CHAT-012: 联网排队项不得误带旧文件原文');
  assert.equal(await input.textContent(), '独立主草稿C12');
  await input.fill('');

  // 对照：关闭联网排队不擅自联网；撤回恢复手动联网状态且不再自动发送
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = true; globalThis.r2StreamText = '第四轮生成中。'; });
  await input.fill('开启第四轮');
  await input.press('Enter');
  await page.locator('article').nth(4).getByText('第四轮生成中。').waitFor();
  await webBtn.click();
  await input.fill('待撤回的联网消息');
  await page.getByTitle('本轮成功后自动发送').click();
  await page.locator('.queue-card').getByRole('button', { name: '撤回到草稿', exact: true }).click();
  assert.equal(await input.textContent(), '待撤回的联网消息');
  assert.equal(await webBtn.getAttribute('aria-pressed'), 'true');
  await webBtn.click();
  await input.fill('离线排队对照');
  await page.getByTitle('本轮成功后自动发送').click();
  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2StreamText = '离线排队完成。'; globalThis.r2Finish?.(); });
  await page.locator('article').nth(5).getByText('离线排队完成。').waitFor();
  const offlineQueued = await app.evaluate(() => globalThis.r2Requests.find((r) => r.userText.includes('离线排队对照')));
  assert.ok(offlineQueued && !offlineQueued.toolNames.includes('web_search'), '关闭联网排队不得擅自联网');
  assert.equal(await app.evaluate(() => globalThis.r2Requests.filter((r) => r.userText.includes('待撤回的联网消息')).length), 0);

  // 另测排队明确选择 @深度研究：不改变正在执行的任务，完成后自动发出的请求有联网工具且无旧文件
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = true; globalThis.r2StreamText = '带旧文件生成中-研究排队对照。'; });
  await input.fill('第五轮测试研究排队');
  await input.press('Enter');
  await page.locator('article').nth(6).getByText('带旧文件生成中-研究排队对照。').waitFor();
  await input.fill('用');
  await page.keyboard.insertText('@深度');
  await page.getByRole('option', { name: /深度研究/ }).waitFor();
  await input.press('Enter');
  await input.locator('.mention').waitFor();
  await page.keyboard.insertText('排队研究对照');
  await page.getByTitle('本轮成功后自动发送').click();
  await page.locator('.queue-card .queue-meta').getByText(/深度研究/).waitFor();
  // 追加一条给当前正在运行的任务，确认正在执行的任务并未获得 web_search
  await app.evaluate(() => { globalThis.r2StreamText = '第五轮追加仍离线。'; });
  await input.fill('继续仅本地分析');
  await input.press('Enter');
  await page.locator('article').nth(6).getByText('第五轮追加仍离线。').waitFor();
  assert.ok(!await app.evaluate(() => globalThis.r2Requests.at(-1).toolNames.includes('web_search')),
    'CHAT-012: 排队 @深度研究不得改变正在执行的任务权限');
  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2StreamText = '排队研究已自动执行。'; globalThis.r2Finish?.(); });
  await page.locator('article').nth(7).getByText('排队研究已自动执行。').waitFor();
  const researchQueued = await app.evaluate(() => globalThis.r2Requests.find((r) => r.userText.includes('排队研究对照')));
  assert.ok(researchQueued && researchQueued.toolNames.includes('web_search'), '排队 @深度研究应拥有联网能力');
  assert.doesNotMatch(researchQueued.userText, /FIXTUREFILE-DESKTOP-11/, '排队 @深度研究不得误带旧文件原文');

  // === 3. CHAT-013 (Repro A 停止/失败/正常完成 + Repro B & A+B+C 联合回滚 + 切会话 + 重开) ===
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2StreamText = '原始完整回答-R1'; });
  await input.fill('回滚测试轮一');
  await input.press('Enter');
  await page.locator('article').nth(0).getByText('原始完整回答-R1').waitFor();
  await app.evaluate(() => { globalThis.r2StreamText = '后续完整回答-R2'; });
  await input.fill('回滚测试轮二');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('后续完整回答-R2').waitFor();

  // Repro A1: 重新生成中排队 A -> 停止 -> 回滚旧回答且 A 发射 0 次并保留在 QueueCard
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = true; globalThis.r2StreamText = '重新生成中-A1'; });
  await page.locator('article').nth(1).getByTitle('重新生成').click();
  await page.locator('article').nth(1).getByText('重新生成中-A1').waitFor();
  await input.fill('QUEUE-A-STOP-013');
  await page.getByTitle('本轮成功后自动发送').click();
  await page.locator('.queue-card').getByText('QUEUE-A-STOP-013').waitFor();
  await page.getByTitle('停止生成').click();
  await page.locator('article').nth(1).getByText('后续完整回答-R2').waitFor();
  await page.locator('.queue-card.held').getByText('QUEUE-A-STOP-013').waitFor();
  await page.waitForTimeout(120);
  assert.equal(await app.evaluate(() => globalThis.r2Requests.filter((r) => r.userText.includes('QUEUE-A-STOP-013')).length), 0,
    'CHAT-013A: 重新生成停止回滚时绝对不能自动发送排队 A');
  await page.locator('.queue-card').getByRole('button', { name: '移除', exact: true }).click();

  // Repro A2: 重新生成中排队 A -> 模型失败(429) -> 回滚旧回答且 A 发射 0 次并保留在 QueueCard
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2HoldBeforeFirst = true; globalThis.r2Hold = false; });
  await page.locator('article').nth(1).getByTitle('重新生成').click();
  await page.getByTitle('停止生成').waitFor();
  await input.fill('QUEUE-A-ERR-013');
  await page.getByTitle('本轮成功后自动发送').click();
  await page.locator('.queue-card').getByText('QUEUE-A-ERR-013').waitFor();
  // 触发失败：先追加一条触发下次 429 报错
  await app.evaluate(() => { globalThis.r2HoldBeforeFirst = false; globalThis.r2FailNext = true; });
  await input.fill('触发429失败');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('后续完整回答-R2').waitFor();
  await page.locator('.queue-card.held').getByText('QUEUE-A-ERR-013').waitFor();
  await page.locator('article').nth(1).locator('.rollback-recovered').getByText('触发429失败').waitFor();
  assert.equal(await app.evaluate(() => globalThis.r2Requests.filter((r) => r.userText.includes('QUEUE-A-ERR-013')).length), 0,
    'CHAT-013A: 重新生成失败回滚时绝对不能自动发送排队 A');
  await page.locator('.queue-card').getByRole('button', { name: '移除', exact: true }).click();

  // Repro A3: 重新生成中排队 A -> 正常完成 -> 恰好自动发送 1 次（且未处理的旧恢复卡「触发429失败」仍保留）
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = true; globalThis.r2StreamText = '重新生成成功-R2新'; });
  await page.locator('article').nth(1).getByTitle('重新生成').click();
  await page.locator('article').nth(1).getByText('重新生成成功-R2新').waitFor();
  await input.fill('QUEUE-A-OK-013');
  await page.getByTitle('本轮成功后自动发送').click();
  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2StreamText = '自动发出第三轮-R3'; globalThis.r2Finish?.(); });
  await page.locator('article').nth(2).getByText('自动发出第三轮-R3').waitFor();
  assert.equal(await app.evaluate(() => globalThis.r2Requests.filter((r) => r.userText.includes('QUEUE-A-OK-013')).length), 1,
    'CHAT-013A: 重新生成正常完成应恰好自动发送排队 A 一次');
  await page.locator('article').nth(1).locator('.rollback-recovered').getByText('触发429失败').waitFor();
  await page.locator('article').nth(1).locator('.rollback-recovered').getByRole('button', { name: '移除', exact: true }).click();
  await page.locator('article').nth(1).locator('.rollback-recovered').waitFor({ state: 'detached' });

  // Repro B + 联合 A/B/C + 切会话 + 回滚保留后续历史 + 重载持久不误发
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = true; globalThis.r2StreamText = '重生成第一轮初稿'; });
  await page.locator('article').nth(0).getByTitle('重新生成').click();
  await page.locator('article').nth(0).getByRole('button', { name: '重新生成', exact: true }).click();
  await page.locator('article').nth(0).getByText('重生成第一轮初稿').waitFor();
  // 排队 A（带联网）
  await webBtn.click();
  await input.fill('联合排队A-013');
  await page.getByTitle('本轮成功后自动发送').click();
  await page.locator('.queue-card').getByText('联合排队A-013').waitFor();
  // 直接追加 B，等气泡与模型收到 B
  await app.evaluate(() => { globalThis.r2StreamText = '收到联合追加B后的流式回复'; });
  await input.fill('联合追加B-013');
  await input.press('Enter');
  await page.locator('.revision-user .question').getByText('联合追加B-013').waitFor();
  await page.locator('article').nth(0).getByText('收到联合追加B后的流式回复').waitFor();
  assert.ok(await app.evaluate(() => globalThis.r2Requests.some((r) => r.userText.includes('联合追加B-013'))));
  // 写草稿 C，切换会话再切回
  await input.fill('联合草稿C-013');
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await page.getByTitle('回滚测试轮一').click();
  await page.locator('.queue-card').getByText('联合排队A-013').waitFor();
  assert.equal(await input.textContent(), '联合草稿C-013');
  // 停止：清主草稿前先验证通过 IPC 停止（模拟停止回滚）
  const activeTid = await page.evaluate(async () => (await window.chat.list()).find((t) => t.title === '回滚测试轮一').id);
  await page.evaluate((tid) => window.chat.stop(tid), activeTid);
  await page.locator('article').nth(0).getByText('原始完整回答-R1').waitFor();
  // 保留原回答及后续两轮，A 保留且未发送，B 在界面与 list() 可找回且标明已提交，C 完好无损
  assert.equal(await page.locator('article').count(), 3, '回滚应保留后续历史轮次');
  assert.equal(await app.evaluate(() => globalThis.r2Requests.filter((r) => r.userText.includes('联合排队A-013')).length), 0);
  await page.locator('.queue-card.held').getByText('联合排队A-013').waitFor();
  await page.locator('.rollback-recovered').getByText('联合追加B-013').waitFor();
  await page.locator('.rollback-recovered').getByText(/已提交/).waitFor();
  assert.equal(await input.textContent(), '联合草稿C-013');
  assert.ok(await page.locator('.rollback-recovered').getByRole('button', { name: '移入草稿', exact: true }).first().isDisabled(),
    '输入框已有草稿 C 时禁止覆盖草稿');
  const persistedB = await page.evaluate(async () => {
    const t = (await window.chat.list()).find((x) => x.title === '回滚测试轮一');
    return t?.messages[1]?.rolledBackRevisions?.find((r) => r.text === '联合追加B-013');
  });
  assert.ok(persistedB && persistedB.submitted === true, 'CHAT-013B: window.chat.list() 必须持久保留追加 B 及其已提交状态');

  // 重载页面验证：B 仍持久可见且不误发，A 不自动发，C 保持文字草稿
  await app.evaluate(() => { globalThis.r2Requests = []; });
  await page.reload();
  await page.locator('.prompt').waitFor();
  await page.getByTitle('回滚测试轮一').click();
  await page.locator('.rollback-recovered').getByText('联合追加B-013').waitFor();
  await page.screenshot({ path: 'build/chat013-rollback-light.png', scale: 'css' });
  assert.equal(await input.textContent(), '联合草稿C-013');
  assert.equal(await page.locator('.queue-card').count(), 0);
  assert.equal(await app.evaluate(() => globalThis.r2Requests.length), 0);
  // 清空草稿 C 后可将回滚追加 B 移入主草稿，且移除后不再重复显示
  await input.fill('');
  await page.locator('.rollback-recovered').getByRole('button', { name: '移入草稿', exact: true }).first().click();
  assert.equal(await input.textContent(), '联合追加B-013');
  await page.locator('.rollback-recovered').waitFor({ state: 'detached' });
  await input.fill('');

  // === 4. CHAT-015 (运行中统一模型与思考控件固定并与实际请求一致，排队项可独立设置思考强度) ===
  // 4a. 初始关闭深度思考
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  assert.equal(await pickerBtn.getAttribute('data-effort'), 'off');
  assert.ok(!await pickerBtn.isDisabled());
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = true; globalThis.r2StreamText = '普通模式初稿。'; });
  await input.fill('测试初始关闭思考');
  await input.press('Enter');
  await page.getByText('普通模式初稿。').waitFor();
  // 运行中主框控件必须禁用且反映本轮实际状态 off
  assert.ok(await pickerBtn.isDisabled(), 'CHAT-015: 运行中主框模型与思考控件必须禁用，不能假装可切换当前追加');
  assert.equal(await pickerBtn.getAttribute('data-effort'), 'off');
  // 排队项独立开启深度思考，不影响当前追加
  await input.fill('排队开启深度思考');
  await page.getByTitle('本轮成功后自动发送').click();
  const qPicker = page.locator('.queue-card .model-picker-trigger');
  assert.equal(await qPicker.getAttribute('data-effort'), 'off');
  await setEffortOn(qPicker, '高');
  assert.equal(await qPicker.getAttribute('data-effort'), 'high');
  await page.screenshot({ path: 'build/chat015-queue-think-light.png', scale: 'css' });
  // 当前任务追加仍为 disabled
  await app.evaluate(() => { globalThis.r2StreamText = '关闭思考追加回复。'; });
  await input.fill('在关闭思考任务中追加');
  await input.press('Enter');
  await page.getByText('关闭思考追加回复。').waitFor();
  assert.equal(await app.evaluate(() => globalThis.r2Requests.at(-1).thinking), 'disabled');
  // 切换到新空闲会话时控件应恢复可点击，切回仍禁用
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  assert.ok(!await pickerBtn.isDisabled());
  await page.getByTitle('测试初始关闭思考').click();
  assert.ok(await pickerBtn.isDisabled());
  // 结束当前任务 -> 排队项以 thinking=enabled 发出
  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2StreamText = '排队思考回复。'; globalThis.r2Finish?.(); });
  await page.locator('article').nth(1).getByText('排队思考回复。').waitFor();
  assert.equal(await app.evaluate(() => globalThis.r2Requests.find((r) => r.userText.includes('排队开启深度思考')).thinking), 'enabled');

  // 4b. 初始开启深度思考 -> 运行中禁用且 data-effort="high"，点击追加仍为 enabled，排队项默认关闭并以 disabled 发出
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await setEffortOn(pickerBtn, '高');
  assert.equal(await pickerBtn.getAttribute('data-effort'), 'high');
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = true; globalThis.r2StreamText = '思考模式初稿。'; });
  await input.fill('测试初始开启思考');
  await input.press('Enter');
  await page.getByText('思考模式初稿。').waitFor();
  assert.ok(await pickerBtn.isDisabled());
  assert.equal(await pickerBtn.getAttribute('data-effort'), 'high');
  await input.fill('排队关闭深度思考');
  await page.getByTitle('本轮成功后自动发送').click();
  assert.equal(await page.locator('.queue-card .model-picker-trigger').getAttribute('data-effort'), 'off');
  await app.evaluate(() => { globalThis.r2StreamText = '开启思考追加回复。'; });
  await input.fill('在开启思考任务中追加');
  await page.getByTitle('追加到当前任务 (Enter)').click();
  await page.getByText('开启思考追加回复。').waitFor();
  assert.equal(await app.evaluate(() => globalThis.r2Requests.at(-1).thinking), 'enabled');
  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2StreamText = '排队关闭思考回复。'; globalThis.r2Finish?.(); });
  await page.locator('article').nth(1).getByText('排队关闭思考回复。').waitFor();
  assert.equal(await app.evaluate(() => globalThis.r2Requests.find((r) => r.userText.includes('排队关闭深度思考')).thinking), 'disabled');

  // 结束后验证普通下一轮恢复默认关闭，以及撤回开启思考的排队项后恢复设置归属，再测重试继承
  assert.equal(await pickerBtn.getAttribute('data-effort'), 'off');
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = true; globalThis.r2StreamText = '验证撤回思考归属。'; });
  await input.fill('测试撤回思考');
  await input.press('Enter');
  await page.locator('article').nth(2).getByText('验证撤回思考归属。').waitFor();
  await input.fill('已开思考待撤回');
  await page.getByTitle('本轮成功后自动发送').click();
  await setEffortOn(page.locator('.queue-card .model-picker-trigger'), '高');
  await page.getByTitle('停止生成').click();
  await page.locator('article').nth(2).getByText('已停止生成').waitFor();
  await page.locator('.queue-card').getByRole('button', { name: '移入草稿', exact: true }).click();
  assert.equal(await input.textContent(), '已开思考待撤回');
  assert.equal(await pickerBtn.getAttribute('data-effort'), 'high', 'CHAT-015: 撤回开启思考的排队项应恢复主框思考强度');
  // 发送并模拟首次失败后重试，验证重试沿用原回答的思考设置
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = false; globalThis.r2FailNext = true; });
  await input.press('Enter');
  await page.locator('article').nth(3).getByText(/HTTP 429/).waitFor();
  assert.equal(await app.evaluate(() => globalThis.r2Requests.at(-1).thinking), 'enabled');
  await app.evaluate(() => { globalThis.r2StreamText = '重试继承思考回复。'; });
  await page.locator('article').nth(3).getByRole('button', { name: '重试', exact: true }).click();
  await page.locator('article').nth(3).getByText('重试继承思考回复。').waitFor();
  await page.locator('article').nth(3).locator('.thinking').getByText('深度思考').waitFor();
  assert.equal(await app.evaluate(() => globalThis.r2Requests.at(-1).thinking), 'enabled', 'CHAT-015: 重试应沿用原回答的深度思考设置');

  // === 5. CHAT-016 (无工具普通聊天追加不显示 0 次工具日志、不重复追加文案、明暗窄窗截图 + 诊断仍可用) ===
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await app.evaluate(() => { globalThis.r2HoldBeforeFirst = true; globalThis.r2Hold = true; globalThis.r2StreamText = '阳光洒在安静的小镇青石路上，风铃轻轻作响。'; });
  await input.fill('写一个轻松的小故事');
  await input.press('Enter');
  await page.getByTitle('停止生成').waitFor();
  // 首字前追加
  await app.evaluate(() => { globalThis.r2HoldBeforeFirst = false; });
  await input.fill('先定个清晨开场');
  await input.press('Enter');
  await page.getByText('阳光洒在安静的小镇青石路上，风铃轻轻作响。').waitFor();
  assert.equal(await page.locator('.run-log').count(), 0, 'CHAT-016: 首字前无工具追加不得显示执行日志');

  // 正文中追加「保留开头，改成悬疑风格」
  await app.evaluate(() => { globalThis.r2StreamText = '阳光洒在安静的小镇青石路上，但所有门窗都在正午紧闭，钟楼指针停在了零点。'; });
  await input.fill('保留开头，改成悬疑风格');
  await input.press('Enter');
  await page.getByText('所有门窗都在正午紧闭').waitFor();
  const runningArt = await page.locator('article').innerText();
  assert.equal(await page.locator('.run-log').count(), 0, 'CHAT-016: 生成中无工具追加不得出现 .run-log');
  assert.doesNotMatch(runningArt, /工具调用|原始要求|已更新执行预算/, 'CHAT-016: 生成中不得显示零调用日志或内部预算文案');
  assert.equal(runningArt.split('保留开头，改成悬疑风格').length - 1, 1, 'CHAT-016: 每条用户追加在生成中只显示一次');
  assert.equal(await page.getByTitle('停止生成').count(), 1, '仅右下角一个停止入口');
  await page.screenshot({ path: 'build/chat016-running-light.png', scale: 'css' });

  // 再次追加长文本并完成
  const longAppend = '请在结尾加一句悬念伏笔，交代那只一直在暗处观察的怀表来历，并保持简洁紧凑的节奏。';
  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2StreamText = '阳光洒在安静的小镇青石路上，但所有门窗都在正午紧闭。石阶尽头躺着一只逆行的怀表。'; });
  await input.fill(longAppend);
  await input.press('Enter');
  await page.getByTitle('复制回复').waitFor();
  const doneArt = await page.locator('article').innerText();
  assert.equal(await page.locator('.run-log').count(), 0, 'CHAT-016: 完成后无工具追加仍不得出现 .run-log');
  assert.doesNotMatch(doneArt, /工具调用|原始要求|已更新执行预算/);
  assert.equal(doneArt.split('保留开头，改成悬疑风格').length - 1, 1);
  assert.equal(doneArt.split(longAppend).length - 1, 1);
  assert.ok(doneArt.indexOf('写一个轻松的小故事') < doneArt.indexOf('先定个清晨开场'));
  assert.ok(doneArt.indexOf('先定个清晨开场') < doneArt.indexOf('风铃轻轻作响'));
  assert.ok(doneArt.indexOf('风铃轻轻作响') < doneArt.indexOf('保留开头，改成悬疑风格'));
  assert.ok(doneArt.indexOf('保留开头，改成悬疑风格') < doneArt.indexOf('逆行的怀表'));
  await page.screenshot({ path: 'build/chat016-done-light.png', scale: 'css' });

  // 深色 + 600x480 窄窗截图检查
  await page.setViewportSize({ width: 600, height: 480 });
  await page.getByTitle('深色外观').click();
  await page.locator('html.dark').waitFor();
  await page.screenshot({ path: 'build/chat016-done-dark-narrow.png', scale: 'css' });
  await page.getByTitle('浅色外观').click();
  await page.setViewportSize({ width: 1220, height: 810 });

  // 重开后检查历史仍无零调用日志、不重复，且仍可通过「更多」复制诊断
  await page.reload();
  await page.locator('.prompt').waitFor();
  await page.getByTitle('写一个轻松的小故事').click();
  await page.getByText('逆行的怀表').waitFor();
  assert.equal(await page.locator('.run-log').count(), 0);
  const reloadedArt = await page.locator('article').innerText();
  assert.equal(reloadedArt.split('保留开头，改成悬疑风格').length - 1, 1);
  await app.evaluate(({ clipboard }) => {
    const saved = clipboard.writeText;
    clipboard.writeText = async (s) => { globalThis.r2Diag = s; };
    globalThis.undoR2Diag = () => { clipboard.writeText = saved; };
  });
  try {
    await page.locator('.reply-actions .more-actions').click();
    await page.getByRole('menuitem', { name: '复制诊断信息' }).click();
    await page.getByText('已复制诊断信息', { exact: true }).waitFor();
    const diag = JSON.parse(await app.evaluate(() => globalThis.r2Diag));
    assert.ok(diag.id && Array.isArray(diag.rounds) && diag.rounds.at(-1).applied >= 3);
  } finally {
    await app.evaluate(() => globalThis.undoR2Diag());
  }
}

// 第三轮修复（CHAT-011 连续追加复选框保持与重做保持、CHAT-013 文件/图片/引用完整恢复与二次重生成保留恢复卡）桌面回归。
export async function checkThirdRoundDesktop(page, app) {
  const input = page.getByLabel('消息', { exact: true });
  const webBtn = page.locator('.composer').getByRole('button', { name: '联网', exact: true });

  await app.evaluate(() => {
    globalThis.r3Requests = [];
    globalThis.r3Hold = false;
    globalThis.r3StreamText = 'FIN';
    globalThis.r3Finish = null;
    globalThis.fetch = async (_, { body, signal }) => {
      const { messages, tools } = JSON.parse(body);
      const toolNames = (tools || []).map((t) => t.function?.name || t.type);
      const userParts = messages.filter((m) => m.role === 'user').map((m) => m.content);
      const userText = userParts.map((c) => typeof c === 'string' ? c : JSON.stringify(c)).join('\n');
      const hasImage = userParts.some((c) => Array.isArray(c) && c.some((p) => p.type === 'image_url'));
      globalThis.r3Requests.push({ userText, toolNames, hasImage, allText: JSON.stringify(messages) });
      if (!globalThis.r3Hold) {
        return new Response(
          'data: ' + JSON.stringify({ model: 'mock', choices: [{ delta: { content: globalThis.r3StreamText }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n',
        );
      }
      return new Response(new ReadableStream({
        async start(controller) {
          const enc = new TextEncoder();
          const send = (delta, finish_reason = null) => {
            controller.enqueue(enc.encode('data: ' + JSON.stringify({ model: 'mock', choices: [{ delta, finish_reason }] }) + '\n\n'));
          };
          signal.addEventListener('abort', () => { try { controller.error(new Error('aborted')); } catch {} });
          send({ content: globalThis.r3StreamText });
          await new Promise((resolve) => { globalThis.r3Finish = resolve; });
          if (signal.aborted) return;
          send({ content: '\n\n结束。' }, 'stop');
          controller.enqueue(enc.encode('data: [DONE]\n\n'));
          controller.close();
        },
      }));
    };
  });

  // === 1. CHAT-011: 同任务内连续追加保持取消状态，显式重勾才恢复；重做不带回旧文件；独立新轮仍可复用 ===
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await page.locator('input[type=file]').setInputFiles({
    name: 'fixture-r3.txt', mimeType: 'text/plain', buffer: Buffer.from('FIXTUREFILE-R3-ONLY'),
  });
  await page.getByText(/将发送/).waitFor();
  await app.evaluate(() => { globalThis.r3Hold = false; globalThis.r3StreamText = 'FIN'; });
  await input.fill('保存首轮资料R3');
  await input.press('Enter');
  await page.getByTitle('复制回复').waitFor();

  await app.evaluate(() => { globalThis.r3Requests = []; globalThis.r3Hold = true; globalThis.r3StreamText = 'hello'; });
  await input.fill('第二轮追问R3');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('hello').waitFor();
  const reuseBox = page.locator('.file-policy input[type=checkbox]');
  assert.ok(await reuseBox.isChecked());

  // 取消勾选并发送第一次追加 -> 成功后复选框必须保持取消状态！
  await reuseBox.uncheck();
  assert.ok(!await reuseBox.isChecked());
  await app.evaluate(() => { globalThis.r3StreamText = '第一次取消后回复'; });
  await input.fill('第一次取消追加');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('第一次取消后回复').waitFor();
  assert.ok(!await reuseBox.isChecked(), 'CHAT-011: 同任务内取消后首次追加成功，复选框不得自动恢复勾选');

  // 未再操作开关，直接发送第二次追加 -> 依然不含旧文件与 attachment 工具
  await app.evaluate(() => { globalThis.r3StreamText = '第二次连续追加完成'; });
  await input.fill('第二次连续追加');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('第二次连续追加完成').waitFor();
  const req2 = await app.evaluate(() => globalThis.r3Requests.at(-1));
  assert.doesNotMatch(req2.userText, /FIXTUREFILE-R3-ONLY/, 'CHAT-011: 同任务第二次连续追加不得重新带回旧文件');
  assert.ok(!req2.toolNames.includes('attachment_read'), 'CHAT-011: 同任务第二次连续追加不得重新开放 attachment_read');
  assert.ok(!await reuseBox.isChecked(), 'CHAT-011: 第二次连续追加后复选框仍保持未勾选');

  // 用户显式重新勾选「可用会话资料」并第三次追加 -> 恢复开放 attachment_read，且复选框保持勾选
  await reuseBox.check();
  assert.ok(await reuseBox.isChecked());
  await app.evaluate(() => { globalThis.r3StreamText = '第三次重勾后回复'; });
  await input.fill('第三次显式重勾');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('第三次重勾后回复').waitFor();
  const req3 = await app.evaluate(() => globalThis.r3Requests.at(-1));
  assert.ok(req3.toolNames.includes('attachment_read'), 'CHAT-011: 显式重新勾选后应重新开放 attachment_read');
  assert.ok(await reuseBox.isChecked(), 'CHAT-011: 显式重勾后应保持勾选状态');

  // 再次取消勾选 -> 第四次追加后停止 -> 点击「继续生成」不得带入旧文件，点击「重新生成」也不得带入旧文件
  await reuseBox.uncheck();
  await app.evaluate(() => { globalThis.r3StreamText = '第四次取消后半截'; });
  await input.fill('第四次再次取消');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('第四次取消后半截').waitFor();
  await page.getByTitle('停止生成').click();
  await page.locator('article').nth(1).getByText('已停止生成').waitFor();

  await app.evaluate(() => { globalThis.r3Requests = []; globalThis.r3Hold = false; globalThis.r3StreamText = '继续生成仍无旧文件'; });
  await page.locator('article').nth(1).getByRole('button', { name: '继续生成', exact: true }).click();
  await page.locator('article').nth(1).getByText('继续生成仍无旧文件').waitFor();
  const contReq = await app.evaluate(() => globalThis.r3Requests.at(-1));
  assert.doesNotMatch(contReq.userText, /FIXTUREFILE-R3-ONLY/, 'CHAT-011: 取消复用后点击继续生成不得重新带入旧文件');
  assert.ok(!contReq.toolNames.includes('attachment_read'), 'CHAT-011: 取消复用后点击继续生成不得重新开放 attachment_read');

  // 对该第二轮点击「重新生成」 -> 不得重新带入旧文件或附件工具
  await app.evaluate(() => { globalThis.r3Requests = []; globalThis.r3Hold = false; globalThis.r3StreamText = '重新生成仍无旧文件'; });
  await page.locator('article').nth(1).getByTitle('重新生成').click();
  await page.locator('article').nth(1).getByText('重新生成仍无旧文件').waitFor();
  const regenReq = await app.evaluate(() => globalThis.r3Requests.at(-1));
  assert.doesNotMatch(regenReq.userText, /FIXTUREFILE-R3-ONLY/, 'CHAT-011: 同一问题重新生成不得重新带入旧文件');
  assert.ok(!regenReq.toolNames.includes('attachment_read'), 'CHAT-011: 同一问题重新生成不得重新开放 attachment_read');

  // 独立的新第三轮：复选框恢复默认勾选（遵循原文件复用许可）
  assert.ok(await reuseBox.isChecked(), '独立新一轮提问应默认勾选可用会话资料');
  await app.evaluate(() => { globalThis.r3Requests = []; globalThis.r3StreamText = '独立第三轮完成'; });
  await input.fill('独立新第三轮');
  await input.press('Enter');
  await page.locator('article').nth(2).getByText('独立第三轮完成').waitFor();
  assert.ok(await app.evaluate(() => globalThis.r3Requests.at(-1).toolNames.includes('attachment_list')),
    '独立新一轮应遵循原文件复用许可');

  // === 2. CHAT-013 路径1: 恢复卡移入草稿完整保留文件片段、图片与引用，默认仅本轮且不恢复联网授权 ===
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await app.evaluate(() => { globalThis.r3Hold = false; globalThis.r3StreamText = '可被引用和重生成的完整回答R3'; });
  await input.fill('第三轮回滚基准问题');
  await input.press('Enter');
  await page.locator('article').nth(0).getByText('可被引用和重生成的完整回答R3').waitFor();

  // 重新生成并直接追加：文字 + sample.txt + 图片 card() + 引用回答
  await app.evaluate(() => { globalThis.r3Requests = []; globalThis.r3Hold = true; globalThis.r3StreamText = '重生成初稿'; });
  await page.locator('article').nth(0).getByTitle('重新生成').click();
  await page.locator('article').nth(0).getByText('重生成初稿').waitFor();

  // 选中第一轮回答文本创建引用
  await page.locator('article').nth(0).locator('.markdown p').first().evaluate((node) => {
    const r = document.createRange();
    r.selectNodeContents(node);
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(r);
    node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.getByRole('button', { name: '引用选中内容', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles([
    { name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('RECOVERY-FILE-CONTENT') },
    { name: 'snap.png', mimeType: 'image/png', buffer: card() },
  ]);
  await page.getByText(/将发送/).waitFor();
  await app.evaluate(() => { globalThis.r3StreamText = '已收到混合资料追加'; });
  await input.fill('RECOVERY-INPUT');
  await input.press('Enter');
  await page.locator('article').nth(0).getByText('已收到混合资料追加').waitFor();
  await page.getByTitle('停止生成').click();
  await page.locator('article').nth(0).getByText('可被引用和重生成的完整回答R3').waitFor();

  // 恢复卡展示资料详情（文件名/图片预览/引用），浅色与深色窄窗截图核查
  const cardEl = page.locator('.rollback-recovered');
  await cardEl.getByText('RECOVERY-INPUT').waitFor();
  await cardEl.getByText(/sample\.txt/).waitFor();
  await cardEl.getByText(/snap\.png/).waitFor();
  await page.screenshot({ path: 'build/chat013-r3-card-light.png', scale: 'css' });
  await page.setViewportSize({ width: 600, height: 480 });
  await page.getByTitle('深色外观').click();
  await page.locator('html.dark').waitFor();
  await page.screenshot({ path: 'build/chat013-r3-card-dark-narrow.png', scale: 'css' });
  await page.getByTitle('浅色外观').click();
  await page.setViewportSize({ width: 1220, height: 810 });

  // 有另一份草稿 C 时禁止覆盖；清空后再移入草稿，文件、图片、引用全部恢复且默认为「仅本轮」、联网关闭
  await input.fill('已有草稿C保护');
  assert.ok(await cardEl.getByRole('button', { name: '移入草稿', exact: true }).first().isDisabled());
  await input.fill('');
  await cardEl.getByRole('button', { name: '移入草稿', exact: true }).first().click();
  await cardEl.waitFor({ state: 'detached' });
  assert.equal(await input.textContent(), 'RECOVERY-INPUT');
  assert.equal(await page.locator('.composer .material').count(), 3, 'CHAT-013 路径1: 移入草稿必须完整保留文件、图片与引用');
  assert.equal(await page.getByLabel('新文件使用范围').inputValue(), 'once', '恢复文件默认仅本轮，不得自动恢复会话复用授权');
  assert.equal(await webBtn.getAttribute('aria-pressed'), 'false', '不得自动恢复联网授权');

  // 发送恢复后的草稿，确认真实请求包含 RECOVERY-FILE-CONTENT、图片数据与引用
  await app.evaluate(() => { globalThis.r3Requests = []; globalThis.r3Hold = false; globalThis.r3StreamText = '已收到完整恢复资料'; });
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('已收到完整恢复资料').waitFor();
  const recoveredReq = await app.evaluate(() => globalThis.r3Requests.at(-1));
  assert.match(recoveredReq.userText, /RECOVERY-FILE-CONTENT/, '恢复发送的真实请求必须包含原文件片段');
  assert.equal(recoveredReq.hasImage, true, '恢复发送的真实请求必须包含原图片数据');
  assert.match(recoveredReq.userText, /引用回答/, '恢复发送的真实请求必须包含原引用');

  // === 3. CHAT-013 路径2: 尚未处理的恢复卡在再次成功重新生成与重载后仍保留 ===
  await app.evaluate(() => { globalThis.r3Requests = []; globalThis.r3Hold = true; globalThis.r3StreamText = '等待追加回滚'; });
  await page.locator('article').nth(1).getByTitle('重新生成').click();
  await page.locator('article').nth(1).getByText('等待追加回滚').waitFor();
  await app.evaluate(() => { globalThis.r3StreamText = '收到ROLLBACK-B'; });
  await input.fill('ROLLBACK-B');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('收到ROLLBACK-B').waitFor();
  await page.getByTitle('停止生成').click();
  await page.locator('article').nth(1).getByText('已收到完整恢复资料').waitFor();
  await page.locator('article').nth(1).locator('.rollback-recovered').getByText('ROLLBACK-B').waitFor();

  // 不处理该恢复卡，直接再次重新生成并正常完成
  await app.evaluate(() => { globalThis.r3Requests = []; globalThis.r3Hold = false; globalThis.r3StreamText = '再次成功重新生成的新回答'; });
  await page.locator('article').nth(1).getByTitle('重新生成').click();
  await page.locator('article').nth(1).getByText('再次成功重新生成的新回答').waitFor();
  assert.doesNotMatch(await app.evaluate(() => globalThis.r3Requests.at(-1).allText), /ROLLBACK-B/,
    '旧恢复卡不得自动并入再次重新生成的模型请求');
  await page.locator('article').nth(1).locator('.rollback-recovered').getByText('ROLLBACK-B').waitFor();

  // 重载页面后依然保留且不自动发送
  await app.evaluate(() => { globalThis.r3Requests = []; });
  await page.reload();
  await page.locator('.prompt').waitFor();
  await page.getByTitle('第三轮回滚基准问题').click();
  await page.locator('article').nth(1).locator('.rollback-recovered').getByText('ROLLBACK-B').waitFor();
  assert.equal(await app.evaluate(() => globalThis.r3Requests.length), 0);
}

// 专项修复（CHAT-013 同名附件身份、多片段分组与资料顺序恢复）桌面端到端回归，含真实程序关闭重启与旧记录兼容。
export async function checkRecoveryAttachmentOrder(page, app, profile, restart) {
  async function installMock(currentApp) {
    await currentApp.evaluate(() => {
      globalThis.roRequests = [];
      globalThis.roHold = false;
      globalThis.roFailNext = false;
      globalThis.roStreamText = 'RO-OK';
      globalThis.roFinish = null;
      globalThis.fetch = async (_, { body, signal }) => {
        const { messages, tools } = JSON.parse(body);
        const toolNames = (tools || []).map((t) => t.function?.name || t.type);
        const lastUser = [...messages].reverse().find((m) => m.role === 'user');
        const userText = !lastUser ? '' : typeof lastUser.content === 'string'
          ? lastUser.content
          : lastUser.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
        const images = !lastUser || !Array.isArray(lastUser.content)
          ? []
          : lastUser.content.filter((p) => p.type === 'image_url').map((p) => p.image_url?.url ?? '');
        globalThis.roRequests.push({ userText, images, toolNames, raw: JSON.stringify(messages) });
        if (globalThis.roFailNext) {
          globalThis.roFailNext = false;
          return new Response('', { status: 429 });
        }
        if (!globalThis.roHold) {
          return new Response(
            'data: ' + JSON.stringify({ model: 'mock', choices: [{ delta: { content: globalThis.roStreamText }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n',
          );
        }
        return new Response(new ReadableStream({
          async start(controller) {
            const enc = new TextEncoder();
            const send = (delta, finish_reason = null) => {
              controller.enqueue(enc.encode('data: ' + JSON.stringify({ model: 'mock', choices: [{ delta, finish_reason }] }) + '\n\n'));
            };
            signal.addEventListener('abort', () => { try { controller.error(new Error('aborted')); } catch {} });
            send({ content: globalThis.roStreamText });
            await new Promise((resolve) => { globalThis.roFinish = resolve; });
            if (signal.aborted) return;
            send({ content: '\n\n完成。' }, 'stop');
            controller.enqueue(enc.encode('data: [DONE]\n\n'));
            controller.close();
          },
        }));
      };
    });
  }

  function extractMaterialList(userText) {
    const start = userText.indexOf('[');
    const end = userText.indexOf('\n\n用户问题：\n');
    assert.ok(start >= 0 && end > start, '模型请求必须包含结构化资料前缀');
    return JSON.parse(userText.slice(start, end));
  }

  async function addFilesSequential(p, files) {
    const fileInput = p.locator('input[type=file]');
    const before = await p.locator('.composer .material').count();
    for (let i = 0; i < files.length; i++) {
      await fileInput.setInputFiles(files[i]);
      await p.locator('.composer .material').nth(before + i).waitFor();
    }
    await p.waitForFunction(
      () => !Array.from(document.querySelectorAll('.composer .material small')).some((el) => el.textContent?.includes('正在读取')),
      null,
      { timeout: 15000 },
    );
  }

  await installMock(app);
  let curPage = page;
  let curApp = app;
  const input = () => curPage.getByLabel('消息', { exact: true });
  const webBtn = () => curPage.locator('.composer').getByRole('button', { name: '联网', exact: true });

  // === 场景 A：同名文本文件 alpha.txt(000) -> beta.txt(001) -> alpha.txt(002)（手动停止回滚 + 恢复 + 单独删其一） ===
  await curPage.keyboard.press('Control+n');
  await curPage.locator('.intro').waitFor();
  await curApp.evaluate(() => { globalThis.roHold = false; globalThis.roStreamText = '同名文本基准原回答'; });
  await input().fill('场景A同名文本基准');
  await input().press('Enter');
  await curPage.locator('article').nth(0).getByText('同名文本基准原回答').waitFor();

  await curApp.evaluate(() => { globalThis.roRequests = []; globalThis.roHold = true; globalThis.roStreamText = '重生成流式A'; });
  await curPage.locator('article').nth(0).getByTitle('重新生成').click();
  await curPage.locator('article').nth(0).getByText('重生成流式A').waitFor();

  await addFilesSequential(curPage, [
    { name: 'alpha.txt', mimeType: 'text/plain', buffer: Buffer.from('F-Review-000') },
    { name: 'beta.txt', mimeType: 'text/plain', buffer: Buffer.from('F-Review-001') },
    { name: 'alpha.txt', mimeType: 'text/plain', buffer: Buffer.from('F-Review-002') },
  ]);
  assert.equal(await curPage.locator('.composer .material').count(), 3);
  await curApp.evaluate(() => { globalThis.roStreamText = '已收到三份同名文本'; });
  await input().fill('请按顺序比较这三份资料');
  await input().press('Enter');
  await curPage.locator('article').nth(0).getByText('已收到三份同名文本').waitFor();

  const origA = await curApp.evaluate(() => globalThis.roRequests.at(-1));
  const origAList = extractMaterialList(origA.userText);
  assert.deepEqual(origAList.map((m) => [m.编号, m.title, m.text]), [
    ['【资料1】', 'alpha.txt', 'F-Review-000'],
    ['【资料2】', 'beta.txt', 'F-Review-001'],
    ['【资料3】', 'alpha.txt', 'F-Review-002'],
  ]);
  assert.doesNotMatch(origA.raw, /"attachment"\s*:/, '内部附件标识不得泄露给模型请求');

  // 手动停止回滚 -> 恢复卡显示 3 份资料 -> 移入草稿仍为 3 个独立附件且默认仅本轮
  await curPage.getByTitle('停止生成').click();
  await curPage.locator('article').nth(0).getByText('同名文本基准原回答').waitFor();
  const cardA = curPage.locator('article').nth(0).locator('.rollback-recovered');
  await cardA.getByText('3 份资料').waitFor();
  await cardA.getByRole('button', { name: '移入草稿', exact: true }).click();
  await cardA.waitFor({ state: 'detached' });

  assert.equal(await curPage.locator('.composer .material').count(), 3, '场景A: 移入草稿后必须保持 3 个独立附件，不得合并同名文件');
  assert.equal(await curPage.getByLabel('新文件使用范围').inputValue(), 'once', '恢复文件默认仅本轮');
  assert.equal(await webBtn().getAttribute('aria-pressed'), 'false', '不得自动恢复联网授权');

  // 直接重新发送 -> 校验模型请求顺序与编号对应完全一致
  await curApp.evaluate(() => { globalThis.roRequests = []; globalThis.roHold = false; globalThis.roStreamText = '场景A恢复发送成功'; });
  await input().press('Enter');
  await curPage.locator('article').nth(1).getByText('场景A恢复发送成功').waitFor();
  const recA = await curApp.evaluate(() => globalThis.roRequests.at(-1));
  const recAList = extractMaterialList(recA.userText);
  assert.deepEqual(recAList.map((m) => [m.编号, m.title, m.text]), [
    ['【资料1】', 'alpha.txt', 'F-Review-000'],
    ['【资料2】', 'beta.txt', 'F-Review-001'],
    ['【资料3】', 'alpha.txt', 'F-Review-002'],
  ], '场景A: 恢复发送后的资料顺序必须保持 000 -> 001 -> 002');
  assert.doesNotMatch(recA.raw, /"attachment"\s*:/, '恢复发送后内部附件标识仍不得泄露给模型');

  // === 场景 B：同名图片 image.png(A) -> ref.png(B) -> image.png(C) + 真实关闭重启 Electron 恢复 ===
  const imgA = labeledCard('IMG-A-101', '#b91c1c', 360, 180);
  const imgB = labeledCard('IMG-B-202', '#15803d', 200, 120);
  const imgC = labeledCard('IMG-C-303', '#6d28d9', 440, 220);

  await curPage.keyboard.press('Control+n');
  await curPage.locator('.intro').waitFor();
  await curApp.evaluate(() => { globalThis.roHold = false; globalThis.roStreamText = '同名图片基准原回答'; });
  await input().fill('场景B同名图片基准');
  await input().press('Enter');
  await curPage.locator('article').nth(0).getByText('同名图片基准原回答').waitFor();

  await curApp.evaluate(() => { globalThis.roRequests = []; globalThis.roHold = true; globalThis.roStreamText = '重生成流式B'; });
  await curPage.locator('article').nth(0).getByTitle('重新生成').click();
  await curPage.locator('article').nth(0).getByText('重生成流式B').waitFor();

  await addFilesSequential(curPage, [
    { name: 'image.png', mimeType: 'image/png', buffer: imgA },
    { name: 'ref.png', mimeType: 'image/png', buffer: imgB },
    { name: 'image.png', mimeType: 'image/png', buffer: imgC },
  ]);
  assert.equal(await curPage.locator('.composer .material').count(), 3);
  await curApp.evaluate(() => { globalThis.roStreamText = '已收到三张同名图片'; });
  await input().fill('请比较第一张与第二张图片');
  await input().press('Enter');
  await curPage.locator('article').nth(0).getByText('已收到三张同名图片').waitFor();
  // 等待 350ms 确保流式落盘（250ms 防抖刷入 SQLite）后再真正关闭应用
  await curPage.waitForTimeout(350);

  const origB = await curApp.evaluate(() => globalThis.roRequests.at(-1));
  assert.equal(origB.images.length, 3);
  assert.equal(new Set(origB.images).size, 3, '三张测试图片编码结果必须互不相同');
  const origBList = extractMaterialList(origB.userText);
  assert.deepEqual(origBList.map((m) => [m.编号, m.title, m.图片顺序]), [
    ['【资料1】', 'image.png', 1],
    ['【资料2】', 'ref.png', 2],
    ['【资料3】', 'image.png', 3],
  ]);

  // 真实关闭 Electron 并使用同一用户目录重启！
  ({ page: curPage, app: curApp } = await restart());
  await installMock(curApp);
  await curPage.getByTitle('场景B同名图片基准').click();
  await curPage.locator('article').nth(0).getByText('同名图片基准原回答').waitFor();
  assert.equal(await curApp.evaluate(() => globalThis.roRequests.length), 0, '重启后不得自动发送恢复内容');

  const cardB = curPage.locator('article').nth(0).locator('.rollback-recovered');
  await cardB.getByText('3 份资料').waitFor();
  await cardB.getByRole('button', { name: '移入草稿', exact: true }).click();
  await cardB.waitFor({ state: 'detached' });

  assert.equal(await curPage.locator('.composer .material').count(), 3, '场景B: 关闭重启移入草稿后必须保持 3 张独立图片附件');
  await curApp.evaluate(() => { globalThis.roRequests = []; globalThis.roHold = false; globalThis.roStreamText = '场景B重启恢复发送成功'; });
  await input().press('Enter');
  await curPage.locator('article').nth(1).getByText('场景B重启恢复发送成功').waitFor();

  const recB = await curApp.evaluate(() => globalThis.roRequests.at(-1));
  assert.equal(recB.images.length, 3);
  assert.deepEqual(recB.images, origB.images, '场景B: 恢复后实际模型请求的完整图片数据与排列顺序必须与原始请求逐张一致');
  const recBList = extractMaterialList(recB.userText);
  assert.deepEqual(recBList.map((m) => [m.编号, m.title, m.图片顺序]), [
    ['【资料1】', 'image.png', 1],
    ['【资料2】', 'ref.png', 2],
    ['【资料3】', 'image.png', 3],
  ]);

  // === 场景 C：相邻同名多片段文件 + 交错文本/图片/引用 + 429 失败回滚 + 恢复后单独删除其一 ===
  const multiA = 'MA-SEG1-' + 'a'.repeat(900) + '\nMA-SEG2-' + 'b'.repeat(900);
  const multiB = 'MB-SEG1-' + 'c'.repeat(900) + '\nMB-SEG2-' + 'd'.repeat(900);

  await curPage.keyboard.press('Control+n');
  await curPage.locator('.intro').waitFor();
  await curApp.evaluate(() => { globalThis.roHold = false; globalThis.roStreamText = '可被引用与失败回滚的完整回答C'; });
  await input().fill('场景C多片段与混合顺序');
  await input().press('Enter');
  await curPage.locator('article').nth(0).getByText('可被引用与失败回滚的完整回答C').waitFor();

  await curApp.evaluate(() => { globalThis.roRequests = []; globalThis.roHold = true; globalThis.roStreamText = '重生成流式C'; });
  await curPage.locator('article').nth(0).getByTitle('重新生成').click();
  await curPage.locator('article').nth(0).getByText('重生成流式C').waitFor();

  // 构造交错顺序：同名多片段文件1(report.txt) -> 同名多片段文件2(report.txt) -> 引用回答 -> 图片(pic.png) -> 同名短文本(report.txt)
  await addFilesSequential(curPage, [
    { name: 'report.txt', mimeType: 'text/plain', buffer: Buffer.from(multiA) },
    { name: 'report.txt', mimeType: 'text/plain', buffer: Buffer.from(multiB) },
  ]);
  // 选中当前回复创建引用
  await curPage.locator('article').nth(0).locator('.markdown p').first().evaluate((node) => {
    const r = document.createRange();
    r.selectNodeContents(node);
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(r);
    node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await curPage.getByRole('button', { name: '引用选中内容', exact: true }).click();
  await addFilesSequential(curPage, [
    { name: 'pic.png', mimeType: 'image/png', buffer: imgB },
    { name: 'report.txt', mimeType: 'text/plain', buffer: Buffer.from('SHORT-REPORT-C3') },
  ]);
  assert.equal(await curPage.locator('.composer .material').count(), 5);

  // 追加并触发 429 失败回滚
  await curApp.evaluate(() => { globalThis.roHold = false; globalThis.roFailNext = true; });
  await input().fill('核对两个同名多片段与交错资料');
  await input().press('Enter');
  await curPage.locator('article').nth(0).getByText('可被引用与失败回滚的完整回答C').waitFor();

  const cardC = curPage.locator('article').nth(0).locator('.rollback-recovered');
  await cardC.getByText('核对两个同名多片段与交错资料').waitFor();
  await cardC.getByRole('button', { name: '移入草稿', exact: true }).click();
  await cardC.waitFor({ state: 'detached' });

  // 必须恢复为恰好 5 个附件：前两个各自是 2 段多片段文件（互不合并），第 3 个是引用，第 4 个是图片，第 5 个是独立单段同名文件
  assert.equal(await curPage.locator('.composer .material').count(), 5, '场景C: 相邻同名多片段与交错资料必须恢复为 5 个独立附件');
  const matSummaries = await curPage.locator('.composer .material summary').allInnerTexts();
  assert.match(matSummaries[0], /report\.txt[\s\S]*2 \/ 2/);
  assert.match(matSummaries[1], /report\.txt[\s\S]*2 \/ 2/);
  assert.match(matSummaries[2], /引用回答/);
  assert.match(matSummaries[3], /pic\.png/);
  assert.match(matSummaries[4], /report\.txt[\s\S]*第 1 行/);

  // 单独删除第 1 个同名 report.txt，验证不影响第 2 个多片段 report.txt 与第 5 个单段 report.txt
  await curPage.locator('.composer .material').nth(0).locator('button[title^="移除"]').click();
  assert.equal(await curPage.locator('.composer .material').count(), 4, '单独删除一个同名附件不得影响其他同名附件');

  await curApp.evaluate(() => { globalThis.roRequests = []; globalThis.roHold = false; globalThis.roStreamText = '场景C删一发四成功'; });
  await input().press('Enter');
  await curPage.locator('article').nth(1).getByText('场景C删一发四成功').waitFor();
  const recC = await curApp.evaluate(() => globalThis.roRequests.at(-1));
  const recCList = extractMaterialList(recC.userText);
  assert.equal(recCList.length, 5, '剩 4 个附件共 5 段（多片段B 2段 + 引用 1段 + 图片 1段 + 短文本C3 1段）');
  assert.match(recCList[0].text, /^MB-SEG1-/);
  assert.match(recCList[1].text, /^MB-SEG2-/);
  assert.equal(recCList[2].title, '引用回答');
  assert.equal(recCList[3].title, 'pic.png');
  assert.equal(recCList[3].图片顺序, 1);
  assert.equal(recCList[4].text, 'SHORT-REPORT-C3');
  assert.doesNotMatch(recC.userText, /MA-SEG1-|MA-SEG2-/, '被删除的第一个同名多片段文件不得发出');

  // === 场景 C2：单个多片段文件 + 三个同名不同内容文件（相邻）恢复后正确分组且互不合并 ===
  const soloMultiText = 'SOLO-P1-' + 'x'.repeat(900) + '\nSOLO-P2-' + 'y'.repeat(900);
  await curApp.evaluate(() => { globalThis.roRequests = []; globalThis.roHold = true; globalThis.roStreamText = '重生成流式C2'; });
  await curPage.locator('article').nth(1).getByTitle('重新生成').click();
  await curPage.locator('article').nth(1).getByText('重生成流式C2').waitFor();
  await addFilesSequential(curPage, [
    { name: 'solo-multi.txt', mimeType: 'text/plain', buffer: Buffer.from(soloMultiText) },
    { name: 'same.txt', mimeType: 'text/plain', buffer: Buffer.from('SAME-CONTENT-1') },
    { name: 'same.txt', mimeType: 'text/plain', buffer: Buffer.from('SAME-CONTENT-2') },
    { name: 'same.txt', mimeType: 'text/plain', buffer: Buffer.from('SAME-CONTENT-3') },
  ]);
  assert.equal(await curPage.locator('.composer .material').count(), 4);
  await curApp.evaluate(() => { globalThis.roStreamText = '已收到C2'; });
  await input().fill('检查单多片段与三同名文件');
  await input().press('Enter');
  await curPage.locator('article').nth(1).getByText('已收到C2').waitFor();
  await curPage.getByTitle('停止生成').click();
  await curPage.locator('article').nth(1).getByText('场景C删一发四成功').waitFor();

  const cardC2 = curPage.locator('article').nth(1).locator('.rollback-recovered');
  await cardC2.getByText('检查单多片段与三同名文件').waitFor();
  await cardC2.getByRole('button', { name: '移入草稿', exact: true }).click();
  await cardC2.waitFor({ state: 'detached' });
  assert.equal(await curPage.locator('.composer .material').count(), 4, '场景C2: 单个多片段(1) + 三个同名文件(3) 必须恢复为 4 个附件');
  const c2Summaries = await curPage.locator('.composer .material summary').allInnerTexts();
  assert.match(c2Summaries[0], /solo-multi\.txt[\s\S]*2 \/ 2/);
  assert.match(c2Summaries[1], /same\.txt[\s\S]*第 1 行/);
  assert.match(c2Summaries[2], /same\.txt[\s\S]*第 1 行/);
  assert.match(c2Summaries[3], /same\.txt[\s\S]*第 1 行/);

  await curApp.evaluate(() => { globalThis.roRequests = []; globalThis.roHold = false; globalThis.roStreamText = '场景C2恢复发送成功'; });
  await input().press('Enter');
  await curPage.locator('article').nth(2).getByText('场景C2恢复发送成功').waitFor();
  const recC2List = extractMaterialList((await curApp.evaluate(() => globalThis.roRequests.at(-1))).userText);
  assert.equal(recC2List.length, 5);
  assert.match(recC2List[0].text, /^SOLO-P1-/);
  assert.match(recC2List[1].text, /^SOLO-P2-/);
  assert.equal(recC2List[2].text, 'SAME-CONTENT-1');
  assert.equal(recC2List[3].text, 'SAME-CONTENT-2');
  assert.equal(recC2List[4].text, 'SAME-CONTENT-3');

  // === 场景 D：旧版缺少 attachment 字段的恢复记录（直接写入 SQLite）重启后保守恢复，不按文件名合并也不重排 ===
  const legacyThreadId = await curPage.evaluate(async () => (await window.chat.list()).find((t) => t.title === '场景A同名文本基准').id);
  const legacyTargetReplyId = await curPage.evaluate(async (tid) => (await window.chat.list()).find((t) => t.id === tid).messages[1].id, legacyThreadId);
  ({ page: curPage, app: curApp } = await restart(() => {
    const rawDb = new DatabaseSync(join(profile, 'chats.sqlite'));
    try {
      const store = sqliteMemory(rawDb, 'chat');
      const row = store.query({ scope: legacyThreadId, id: legacyTargetReplyId })[0];
      assert.ok(row, '应查到原回答记录');
      store.change([{
        put: {
          scope: row.scope,
          id: row.id,
          kind: row.kind,
          source: row.source,
          text: row.text,
          metadata: {
            ...row.metadata,
            rolledBackRevisions: [{
              id: 'legacy-rb-001',
              created: Date.now(),
              text: '旧版无身份字段恢复测试',
              submitted: true,
              materials: [
                { title: 'dup.txt', location: '第 1 行', text: 'LEGACY-000', reusable: false },
                { title: 'mid.txt', location: '第 1 行', text: 'LEGACY-001', reusable: false },
                { title: 'dup.txt', location: '第 1 行', text: 'LEGACY-002', reusable: false },
              ],
            }],
          },
        },
        at: row.updated,
      }]);
    } finally {
      rawDb.close();
    }
  }));
  await installMock(curApp);
  await curPage.getByTitle('场景A同名文本基准').click();
  const cardLegacy = curPage.locator('article').nth(0).locator('.rollback-recovered');
  await cardLegacy.getByText('旧版无身份字段恢复测试').waitFor();
  await cardLegacy.getByRole('button', { name: '移入草稿', exact: true }).click();
  await cardLegacy.waitFor({ state: 'detached' });

  assert.equal(await curPage.locator('.composer .material').count(), 3, '旧版缺少 attachment 字段时必须保守保留 3 个独立项，不得合并重排');
  await curApp.evaluate(() => { globalThis.roRequests = []; globalThis.roHold = false; globalThis.roStreamText = '旧版恢复发送成功'; });
  await input().press('Enter');
  await curPage.locator('article').nth(2).getByText('旧版恢复发送成功').waitFor();
  const recLegacy = await curApp.evaluate(() => globalThis.roRequests.at(-1));
  const recLegacyList = extractMaterialList(recLegacy.userText);
  assert.deepEqual(recLegacyList.map((m) => [m.编号, m.title, m.text]), [
    ['【资料1】', 'dup.txt', 'LEGACY-000'],
    ['【资料2】', 'mid.txt', 'LEGACY-001'],
    ['【资料3】', 'dup.txt', 'LEGACY-002'],
  ], '旧版无 attachment 字段恢复记录必须严格保持原始顺序与内容');

  return { page: curPage, app: curApp };
}
