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
  await page.getByRole('status', { name: '正在生成' }).waitFor();
  // CHAT-018: 执行过程、任务清单、工具日志、研究进度与候选计数均不在 Chat 中展示
  assert.equal(await page.locator('.run-bar, .task-panel, .run-log, .evidence, .research-progress').count(), 0);
  assert.equal(await page.getByRole('button', { name: '补充要求' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '暂停' }).count(), 0);
  assert.equal(await page.getByLabel('本轮补充要求').count(), 0);
  // 仅右下角一个停止入口
  assert.equal(await page.getByTitle('停止生成').count(), 1);
  await page.waitForFunction(async () => {
    const list = await window.chat.list();
    const target = list.find((t) => t.messages.at(-1)?.status === 'generating');
    return !!target?.messages.at(-1)?.run?.tasks?.length;
  });

  // 底层暂停能力保留（通过 IPC 验证 pause / resume 语义）
  const activeRun = await page.evaluate(async () => {
    const list = await window.chat.list();
    const target = list.find((t) => t.messages.at(-1)?.status === 'generating');
    return { id: target.id, run: target.messages.at(-1).run.id };
  });
  await page.evaluate(({ id, run }) => window.chat.control(id, run, { type: 'pause' }), activeRun);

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
  const articleText = await page.locator('article').innerText();
  assert.doesNotMatch(articleText, /已经过时|call-|history_read|【r\d+】|候选 5/);
  assert.equal(await input.textContent(), '这是下一轮的草稿');
  await input.fill('');
  assert.equal(await page.locator('.run-log, .task-panel, .evidence, .memory-info').count(), 0);
  // 仅设一个来源入口，只列出明确引用的历史来源，不把未引用候选塞进来源
  await page.locator('.sources-panel summary', { hasText: /来源 · 1/ }).click();
  assert.equal(await page.locator('.sources-panel .source-row').count(), 1);
  await page.locator('.inline-cite').first().click();
  await page.locator('.question').filter({ hasText: '号码为' }).first().waitFor();

  // 复现未结清任务完成与停止：不展示任务清单，不遗留进行中动画
  await app.evaluate(() => { globalThis.stage = 'unresolved'; });
  await start('核对活动安排时间冲突');
  await page.getByTitle('复制回复').waitFor();
  assert.equal(await page.locator('.task-panel, .run-log').count(), 0);
  await page.setViewportSize({ width: 600, height: 480 });
  assert.ok(await page.locator('.viewport').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));

  await app.evaluate(() => { globalThis.stage = 'stop-task'; });
  await start('执行待停止的任务');
  await page.getByTitle('停止生成').waitFor();
  await page.waitForTimeout(120);
  await page.getByTitle('停止生成').click();
  await page.getByText('已停止生成').waitFor();
  assert.equal(await page.locator('.task-panel, .pulse').count(), 0);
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
    assert.equal(await page.locator('.memory-event, .memory-info').count(), 0);
    const size = await page.evaluate(async () => (await window.chat.notebook()).notes.length);
    assert.equal(size, approve ? 0 : 1);
  }

  // 自动恢复中直接在主框追加要求中断恢复并完成任务（后台恢复不显示执行日志）
  await app.evaluate(() => { globalThis.stage = 'late-revision'; });
  await start('浏览之前的展台记录');
  await page.waitForFunction(async () => {
    const list = await window.chat.list();
    const cur = list.find((t) => t.messages.at(-1)?.status === 'generating');
    return cur?.messages.at(-1)?.run?.recovery === 'summary';
  });
  await input.fill('只核对青松区');
  await input.press('Enter');
  await page.getByText('已按补充要求核对。').waitFor();
  assert.equal(await page.locator('.run-log, .revision-row').count(), 0);

  // 双次失败：明确告知失败原因并提供继续任务 / 重新执行，不暴露 DSML 或诊断菜单
  await app.evaluate(() => { globalThis.stage = 'double-failure'; });
  await start('请回顾展台编号');
  await page.getByText('自动恢复未能生成有效回答。').waitFor();
  assert.equal(await page.locator('.reply-actions .more-actions, .run-log').count(), 0);
  assert.doesNotMatch(await page.locator('article').innerText(), /DSML/);
  assert.equal(await button('继续生成').count(), 0);
  await page.screenshot({ path: 'build/recovery-failed.png', scale: 'css' });
  await app.evaluate(() => { globalThis.stage = 'resume-task'; });
  await button('继续任务').click();
  await page.getByText('已从来源恢复。').waitFor();
  await page.setViewportSize({ width: 1220, height: 810 });
  await page.getByTitle('浅色外观').click();
  // 后台单次恢复成功：直接呈现答案，不打扰用户
  await app.evaluate(() => { globalThis.stage = 'recover'; });
  await start('再次查看展台编号');
  await page.getByText('已恢复并整理展台记录。').waitFor();
  assert.equal(await page.locator('.run-log, .run-result').count(), 0);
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

  // 1. 普通聊天：底部按钮严格依次为 复制回复、朗读回答、重新生成，无诊断菜单、无日志、无思考标签，正文数字与代码原样保留
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await input.fill('普通测试提问-SECRET-PROMPT');
  await input.press('Enter');
  const a1 = page.locator('article').nth(0);
  await a1.getByTitle('复制回复').waitFor();
  const titles = await a1.locator('.reply-actions > button').evaluateAll((btns) => btns.map((b) => b.title));
  assert.deepEqual(titles, ['复制回复', '朗读回答', '重新生成']);
  assert.equal(await a1.locator('.reply-actions .more-actions, .run-log, .thinking').count(), 0);

  // 2. 四次工具调用正常完成：只展示正文，不展示工具日志、任务清单或诊断菜单
  await app.evaluate(() => { globalThis.diagMode = 'four-tools'; });
  await input.fill('四步工具正常完成测试');
  await input.press('Enter');
  const a2 = page.locator('article').nth(1);
  await a2.getByText('四次工具正常完成正文-SECRET-BODY').waitFor();
  assert.equal(await a2.locator('.reply-actions .more-actions, .run-log, .task-panel').count(), 0);

  // 3. 深度思考正常完成：不展示思考标签或内部推理
  await app.evaluate(() => { globalThis.diagMode = 'normal'; });
  await page.locator('.composer .model-picker-trigger').click();
  await page.locator('.model-popover').getByRole('radio', { name: '高', exact: true }).click();
  await page.keyboard.press('Escape');
  await input.fill('深度思考测试');
  await input.press('Enter');
  const a3 = page.locator('article').nth(2);
  await a3.getByTitle('复制回复').waitFor();
  assert.equal(await a3.locator('.thinking, .reply-model, .reply-actions .more-actions').count(), 0);
  assert.doesNotMatch(await a3.innerText(), /secret-thought/);

  // 4. 主动停止 & 截断均保留各自操作按钮且无诊断菜单
  await app.evaluate(() => { globalThis.diagMode = 'hang'; });
  await input.fill('测试主动停止');
  await input.press('Enter');
  const a4 = page.locator('article').nth(3);
  await a4.getByText('将被停止的正文').waitFor();
  await page.getByTitle('停止生成').click();
  await a4.getByText('已停止生成').waitFor();
  await a4.getByRole('button', { name: '继续生成' }).waitFor();
  assert.equal(await a4.locator('.reply-actions .more-actions').count(), 0);

  await app.evaluate(() => { globalThis.diagMode = 'truncate'; });
  await input.fill('测试截断状态');
  await input.press('Enter');
  const a5 = page.locator('article').nth(4);
  await a5.getByRole('button', { name: '继续生成' }).waitFor();
  assert.equal(await a5.locator('.reply-actions .more-actions').count(), 0);

  // 5. 报错后重试仍正常恢复
  await app.evaluate(() => { globalThis.diagMode = 'error-once'; });
  await input.fill('测试报错与重试');
  await input.press('Enter');
  const a6 = page.locator('article').nth(5);
  await a6.getByText(/HTTP 429/).waitFor();
  await a6.getByRole('button', { name: '重试', exact: true }).click();
  await a6.getByText('普通完成回复-SECRET-REPLY').waitFor();
  assert.equal(await a6.locator('.reply-actions .more-actions').count(), 0);

  // 6. 注入旧版无 run 消息，重载后正常可读且无诊断菜单
  const dbFile = join(profile, 'chats.sqlite');
  const sql = new DatabaseSync(dbFile);
  try {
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

  await page.reload();
  await page.locator('.prompt').waitFor();
  await page.getByTitle('旧无记录会话').click();
  await page.getByText('旧回答无run字段').waitFor();
  assert.equal(await page.locator('.reply-actions .more-actions').count(), 0);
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

  // 排除先前会话文件，输入文字追加
  assert.equal(await page.locator('.file-policy').count(), 0);
  const reuseBtn = page.getByRole('button', { name: '包含会话文件', exact: true });
  assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'true');
  await reuseBtn.click();
  assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'false');
  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2StreamText = '已按纯文字重新回答。'; });
  await input.fill('不看旧文件直接答');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('已按纯文字重新回答。').waitFor();
  const reqAfterSkip = await app.evaluate(() => globalThis.r2Requests.at(-1));
  assert.doesNotMatch(reqAfterSkip.userText, /FIXTUREFILE-DESKTOP-11/, 'CHAT-011: 取消可用会话资料后下一请求不得含旧文件原文');
  assert.ok(!reqAfterSkip.toolNames.includes('attachment_list'), 'CHAT-011: 不得继续提供 attachment_list');
  assert.ok(!reqAfterSkip.toolNames.includes('attachment_read'), 'CHAT-011: 不得继续提供 attachment_read');

  // === 2. CHAT-018: 重新生成停止或失败回滚恢复原回答与后续历史，不显示恢复卡、无排队功能，且普通草稿不被覆盖 ===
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

  // 重新生成第一轮 -> 直接追加 B -> 写草稿 C -> 切换会话再切回 -> 停止回滚
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = true; globalThis.r2StreamText = '重生成第一轮初稿'; });
  await page.locator('article').nth(0).getByTitle('重新生成').click();
  await page.locator('article').nth(0).getByRole('button', { name: '重新生成', exact: true }).click();
  await page.locator('article').nth(0).getByText('重生成第一轮初稿').waitFor();
  assert.equal(await page.getByTitle('本轮成功后自动发送').count(), 0);
  await app.evaluate(() => { globalThis.r2StreamText = '收到联合追加B后的流式回复'; });
  await input.fill('联合追加B-013');
  await input.press('Enter');
  await page.locator('.revision-user .question').getByText('联合追加B-013').waitFor();
  await page.locator('article').nth(0).getByText('收到联合追加B后的流式回复').waitFor();
  await input.fill('联合草稿C-013');
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  await page.getByTitle('回滚测试轮一').click();
  assert.equal(await input.textContent(), '联合草稿C-013');
  const activeTid = await page.evaluate(async () => (await window.chat.list()).find((t) => t.title === '回滚测试轮一').id);
  await page.evaluate((tid) => window.chat.stop(tid), activeTid);
  await page.locator('article').nth(0).getByText('原始完整回答-R1').waitFor();
  assert.equal(await page.locator('article').count(), 2, '回滚应保留后续历史轮次');
  assert.equal(await page.locator('.queue-card, .rollback-recovered').count(), 0);
  assert.equal(await input.textContent(), '联合草稿C-013');

  // 重载页面后普通草稿保留、不会自动发送且无恢复卡
  await app.evaluate(() => { globalThis.r2Requests = []; });
  await page.reload();
  await page.locator('.prompt').waitFor();
  await page.getByTitle('回滚测试轮一').click();
  assert.equal(await input.textContent(), '联合草稿C-013');
  assert.equal(await page.locator('.queue-card, .rollback-recovered').count(), 0);
  assert.equal(await app.evaluate(() => globalThis.r2Requests.length), 0);
  await input.fill('');

  // === 3. CHAT-015 (运行中统一模型与思考控件固定并与实际请求一致，重试沿用原思考设置) ===
  // 3a. 初始关闭深度思考
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  assert.equal(await pickerBtn.getAttribute('data-effort'), 'off');
  assert.ok(!await pickerBtn.isDisabled());
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = true; globalThis.r2StreamText = '普通模式初稿。'; });
  await input.fill('测试初始关闭思考');
  await input.press('Enter');
  await page.getByText('普通模式初稿。').waitFor();
  assert.ok(await pickerBtn.isDisabled(), 'CHAT-015: 运行中主框模型与思考控件必须禁用');
  assert.equal(await pickerBtn.getAttribute('data-effort'), 'off');
  await app.evaluate(() => { globalThis.r2StreamText = '关闭思考追加回复。'; });
  await input.fill('在关闭思考任务中追加');
  await input.press('Enter');
  await page.getByText('关闭思考追加回复。').waitFor();
  assert.equal(await app.evaluate(() => globalThis.r2Requests.at(-1).thinking), 'disabled');
  await page.keyboard.press('Control+n');
  await page.locator('.intro').waitFor();
  assert.ok(!await pickerBtn.isDisabled());
  await page.getByTitle('测试初始关闭思考').click();
  assert.ok(await pickerBtn.isDisabled());
  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2Finish?.(); });
  await page.getByTitle('复制回复').waitFor();

  // 3b. 初始开启深度思考 -> 运行中禁用且 data-effort="high"，追加仍为 enabled，失败重试继承思考设置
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
  await app.evaluate(() => { globalThis.r2StreamText = '开启思考追加回复。'; });
  await input.fill('在开启思考任务中追加');
  await page.getByTitle('追加到当前任务 (Enter)').click();
  await page.getByText('开启思考追加回复。').waitFor();
  assert.equal(await app.evaluate(() => globalThis.r2Requests.at(-1).thinking), 'enabled');
  await app.evaluate(() => { globalThis.r2Hold = false; globalThis.r2Finish?.(); });
  await page.getByTitle('复制回复').waitFor();

  assert.equal(await pickerBtn.getAttribute('data-effort'), 'off');
  await setEffortOn(pickerBtn, '高');
  await app.evaluate(() => { globalThis.r2Requests = []; globalThis.r2Hold = false; globalThis.r2FailNext = true; });
  await input.fill('测试失败重试继承思考');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText(/HTTP 429/).waitFor();
  assert.equal(await app.evaluate(() => globalThis.r2Requests.at(-1).thinking), 'enabled');
  await app.evaluate(() => { globalThis.r2StreamText = '重试继承思考回复。'; });
  await page.locator('article').nth(1).getByRole('button', { name: '重试', exact: true }).click();
  await page.locator('article').nth(1).getByText('重试继承思考回复。').waitFor();
  assert.equal(await page.locator('article').nth(1).locator('.thinking').count(), 0);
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

  // 重开后检查历史仍无零调用日志、不重复，且无诊断菜单
  await page.reload();
  await page.locator('.prompt').waitFor();
  await page.getByTitle('写一个轻松的小故事').click();
  await page.getByText('逆行的怀表').waitFor();
  assert.equal(await page.locator('.run-log, .reply-actions .more-actions').count(), 0);
  const reloadedArt = await page.locator('article').innerText();
  assert.equal(reloadedArt.split('保留开头，改成悬疑风格').length - 1, 1);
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
  assert.equal(await page.locator('.file-policy').count(), 0);
  const reuseBtn = page.getByRole('button', { name: '包含会话文件', exact: true });
  assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'true');

  // 排除先前会话文件并发送第一次追加 -> 成功后保持排除状态！
  await reuseBtn.click();
  assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'false');
  await app.evaluate(() => { globalThis.r3StreamText = '第一次取消后回复'; });
  await input.fill('第一次取消追加');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('第一次取消后回复').waitFor();
  assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'false', 'CHAT-011: 同任务内取消后首次追加成功，不得自动恢复包含会话文件');

  // 未再操作开关，直接发送第二次追加 -> 依然不含旧文件与 attachment 工具
  await app.evaluate(() => { globalThis.r3StreamText = '第二次连续追加完成'; });
  await input.fill('第二次连续追加');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('第二次连续追加完成').waitFor();
  const req2 = await app.evaluate(() => globalThis.r3Requests.at(-1));
  assert.doesNotMatch(req2.userText, /FIXTUREFILE-R3-ONLY/, 'CHAT-011: 同任务第二次连续追加不得重新带回旧文件');
  assert.ok(!req2.toolNames.includes('attachment_read'), 'CHAT-011: 同任务第二次连续追加不得重新开放 attachment_read');
  assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'false', 'CHAT-011: 第二次连续追加后仍保持排除状态');

  // 用户显式重新开启「包含会话文件」并第三次追加 -> 恢复开放 attachment_read，且开关保持开启
  await reuseBtn.click();
  assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'true');
  await app.evaluate(() => { globalThis.r3StreamText = '第三次重勾后回复'; });
  await input.fill('第三次显式重勾');
  await input.press('Enter');
  await page.locator('article').nth(1).getByText('第三次重勾后回复').waitFor();
  const req3 = await app.evaluate(() => globalThis.r3Requests.at(-1));
  assert.ok(req3.toolNames.includes('attachment_read'), 'CHAT-011: 显式重新开启后应重新开放 attachment_read');
  assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'true', 'CHAT-011: 显式重开后应保持开启状态');

  // 再次关闭 -> 第四次追加后停止 -> 点击「继续生成」不得带入旧文件，点击「重新生成」也不得带入旧文件
  await reuseBtn.click();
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

  // 独立的新第三轮：开关恢复默认包含（遵循原文件复用许可）
  assert.equal(await reuseBtn.getAttribute('aria-pressed'), 'true', '独立新一轮提问应默认包含可用会话文件');
  await app.evaluate(() => { globalThis.r3Requests = []; globalThis.r3StreamText = '独立第三轮完成'; });
  await input.fill('独立新第三轮');
  await input.press('Enter');
  await page.locator('article').nth(2).getByText('独立第三轮完成').waitFor();
  assert.ok(await app.evaluate(() => globalThis.r3Requests.at(-1).toolNames.includes('attachment_list')),
    '独立新一轮应遵循原文件复用许可');
}
