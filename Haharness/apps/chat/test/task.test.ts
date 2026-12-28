import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHacore } from '@haharness/hacore';
import { generateMessage, lookupWeb } from '@haharness/model';
import { boundedLoop, runLoop } from '@haharness/loop';
import { summarizeTask } from '@haharness/ability';
import { Conversations } from '@haharness/chat/conversations';

function createEnv(t: TestContext, path = ':memory:') {
  const core = createHacore();
  core.register(runLoop, boundedLoop);
  const db = new Conversations(path, () => core);
  t.after(() => db.close());
  return { core, db };
}

test('轻量问答：提及 @Task 问用途与简单计算直接回答，不建空清单也不联网', async (t) => {
  const { core, db } = createEnv(t);
  let calls = 0;
  let offeredWeb = false;
  let sawSelected = false;
  core.register(generateMessage, ({ messages, tools }) => {
    calls++;
    offeredWeb ||= tools.some((d) => d.id.startsWith('web.'));
    const sys = messages[0]!.content;
    if (sys.includes('"由用户在句中选中":true') && sys.includes('"名称":"Task"')) sawSelected = true;
    return { model: 'mock', text: calls === 1 ? 'Task 可以帮你拆分有序步骤并逐项推进。' : '5' };
  });

  const q1 = '请介绍 @Task 能做什么，先别执行';
  const r1 = await db.ask('light', {
    type: 'send',
    question: q1,
    mentions: [{ id: 'manage.task', offset: q1.indexOf('@Task') }],
  }, () => {}, () => {});
  const a1 = r1.thread.messages.at(-1)!;
  assert.equal(a1.status, 'complete');
  assert.equal(a1.run?.tasks, undefined);
  assert.equal(a1.actions, undefined);
  assert.equal(offeredWeb, false);
  assert.equal(sawSelected, true);
  assert.equal(calls, 1);

  // 纯文本 "@Task" 不附带 mentions 不应伪造选中标记
  sawSelected = false;
  const r2 = await db.ask('light', { type: 'send', question: '2+3 等于几，顺便提一句 @Task' }, () => {}, () => {});
  const a2 = r2.thread.messages.at(-1)!;
  assert.equal(a2.content, '5');
  assert.equal(r2.thread.messages.at(-2)!.mentions, undefined);
  assert.equal(a2.run?.tasks, undefined);
  assert.equal(sawSelected, false);
  assert.equal(calls, 2);
});

test('普通三步任务：0/3 -> 1/3 -> 2/3 -> 3/3 普通预算可完整走完且每步持续看见清单', async (t) => {
  const { core, db } = createEnv(t);
  const observedProgress: string[] = [];
  const promptSawTask: string[] = [];
  let step = 0;
  core.register(generateMessage, ({ messages }) => {
    step++;
    const userMsg = messages.find((m) => m.role === 'user')?.content ?? '';
    const match = userMsg.match(/"progress":"([^"]+)"/);
    if (match) promptSawTask.push(match[1]!);
    if (step === 1) {
      return {
        model: 'mock', text: '', toolCalls: [{
          id: 'c1', name: 'task.manage',
          arguments: JSON.stringify({ action: 'create', title: '核对活动安排', steps: '提取时间|计算冲突|给出调整建议', start: '1' }),
        }],
      };
    }
    if (step === 2) {
      return {
        model: 'mock', text: '', toolCalls: [{
          id: 'c2', name: 'task.manage',
          arguments: JSON.stringify({ action: 'update', complete: 's1', start: 's2' }),
        }],
      };
    }
    if (step === 3) {
      return {
        model: 'mock', text: '', toolCalls: [{
          id: 'c3', name: 'task.manage',
          arguments: JSON.stringify({ action: 'update', complete: 's2', start: 's3' }),
        }],
      };
    }
    if (step === 4) {
      return {
        model: 'mock', text: '', toolCalls: [{
          id: 'c4', name: 'task.manage',
          arguments: JSON.stringify({ action: 'update', complete: 's3' }),
        }],
      };
    }
    return { model: 'mock', text: '甲场 9:00–10:00 与乙场 9:40–10:30 重叠 20 分钟（9:40–10:00）。建议将乙场顺延至 10:00 开始。' };
  });

  const q = '用 @Task 分三步核对。甲场 9:00–10:00，乙场 9:40–10:30。先提取时间，再算冲突，最后给调整建议。';
  const result = await db.ask('three-steps', {
    type: 'send',
    question: q,
    mentions: [{ id: 'manage.task', offset: q.indexOf('@Task') }],
  }, (thread) => {
    const task = thread.messages.at(-1)?.run?.tasks?.at(-1);
    if (task) {
      const label = summarizeTask(task).label;
      if (observedProgress.at(-1) !== label) observedProgress.push(label);
    }
  }, () => {});

  const answer = result.thread.messages.at(-1)!;
  assert.equal(answer.status, 'complete', answer.error);
  assert.match(answer.content, /20 分钟/);
  assert.deepEqual(observedProgress, ['已完成 0/3', '已完成 1/3', '已完成 2/3', '已完成 3/3']);
  assert.deepEqual(promptSawTask, ['已完成 0/3', '已完成 1/3', '已完成 2/3', '已完成 3/3']);
  assert.equal(answer.run!.tasks!.at(-1)!.status, 'completed');
});

test('不预选 @Task 时默认可用，模型可自主建单', async (t) => {
  const { core, db } = createEnv(t);
  let step = 0;
  core.register(generateMessage, ({ messages, tools }) => {
    step++;
    assert.ok(tools.some((d) => d.id === 'task.manage'));
    assert.ok(!messages[0]!.content.includes('"由用户在句中选中":true'));
    if (step === 1) {
      return {
        model: 'mock', text: '', toolCalls: [{
          id: 'auto-1', name: 'task.manage',
          arguments: JSON.stringify({ action: 'create', title: '核对安排', steps: '读取安排|汇报结果', start: '1' }),
        }],
      };
    }
    if (step === 2) {
      return {
        model: 'mock', text: '', toolCalls: [{
          id: 'auto-2', name: 'task.manage',
          arguments: JSON.stringify({ action: 'update', complete: 's1,s2' }),
        }],
      };
    }
    return { model: 'mock', text: '已核对完成。' };
  });
  const res = await db.ask('auto', { type: 'send', question: '请列步骤核对两份安排，逐项做完并汇报。' }, () => {}, () => {});
  const answer = res.thread.messages.at(-1)!;
  assert.equal(answer.status, 'complete');
  assert.equal(answer.run!.tasks!.at(-1)!.status, 'completed');
});

test('改变方向：补充要求取消失效步，以及取消整项清单重建且不刷新预算', async (t) => {
  const { core, db } = createEnv(t);
  let step = 0;
  let sawOutdated = false;
  core.register(generateMessage, ({ messages }) => {
    step++;
    const userMsg = messages.find((m) => m.role === 'user')?.content ?? '';
    if (userMsg.includes('"outdated":true')) sawOutdated = true;
    if (step === 1) {
      return {
        model: 'mock', text: '', toolCalls: [{
          id: 'd1', name: 'task.manage',
          arguments: JSON.stringify({ action: 'create', title: '核对安排', steps: '提取时间|算冲突|给建议', start: '1' }),
        }],
      };
    }
    if (step === 2) {
      return {
        model: 'mock', text: '', toolCalls: [{
          id: 'd2', name: 'task.manage',
          arguments: JSON.stringify({ action: 'update', complete: 's1', start: 's2' }),
        }],
      };
    }
    if (step === 3) {
      // 收到补充“只列冲突，不要建议”后取消 s3 并完成 s2
      return {
        model: 'mock', text: '', toolCalls: [{
          id: 'd3', name: 'task.manage',
          arguments: JSON.stringify({ action: 'update', cancel: 's3', complete: 's2' }),
        }],
      };
    }
    return { model: 'mock', text: '重叠时段为 9:40–10:00，共 20 分钟。' };
  });

  let supplemented = false;
  const res = await db.ask('pivot', { type: 'send', question: '核对两份安排并给建议' }, (thread) => {
    const current = thread.messages.at(-1)?.run?.tasks?.at(-1);
    if (!supplemented && current && summarizeTask(current).completed === 1) {
      supplemented = true;
      db.control('pivot', thread.messages.at(-1)!.run!.id, { type: 'supplement', text: '只列冲突，不要建议' });
    }
  }, () => {});

  const ans = res.thread.messages.at(-1)!;
  assert.equal(ans.status, 'complete', ans.error);
  assert.ok(sawOutdated);
  const finalTask = ans.run!.tasks!.at(-1)!;
  assert.equal(finalTask.status, 'completed');
  assert.equal(summarizeTask(finalTask).label, '完成 2/2 · 取消 1');

  // 取消整项并重建，验证新旧清单分明且重建不刷新累计预算
  let rStep = 0;
  core.replace(generateMessage, () => {
    rStep++;
    if (rStep === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'r1', name: 'task.manage', arguments: JSON.stringify({ action: 'create', title: '旧方向', steps: '旧步一|旧步二' }) }] };
    }
    if (rStep === 2) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'r2', name: 'task.manage', arguments: JSON.stringify({ action: 'cancel', reason: '改做另一件事' }) }] };
    }
    if (rStep === 3) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'r3', name: 'task.manage', arguments: JSON.stringify({ action: 'create', title: '新方向', steps: '新步一' }) }] };
    }
    if (rStep === 4) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'r4', name: 'task.manage', arguments: JSON.stringify({ action: 'update', complete: 's3' }) }] };
    }
    return { model: 'mock', text: '已按新方向完成。' };
  });
  const rebuild = await db.ask('rebuild', { type: 'send', question: '先做旧方向，再改做新方向' }, () => {}, () => {});
  const rAns = rebuild.thread.messages.at(-1)!;
  assert.equal(rAns.status, 'complete', rAns.error);
  assert.equal(rAns.run!.tasks!.length, 2);
  assert.equal(rAns.run!.tasks![0]!.status, 'cancelled');
  assert.equal(rAns.run!.tasks![1]!.status, 'completed');
  assert.equal(rAns.run!.rounds![0]!.totalCalls, 4);
});

test('长链裁剪后模型请求仍包含有效清单，且旧版 plans 重启只读可打开', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'haharness-task-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'chat.db');
  const { core, db } = createEnv(t, dbPath);

  // 写入多条较长历史以触发工具结果压缩
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });
  core.register(generateMessage, () => ({ model: 'mock', text: 'rec-' + 'a'.repeat(1500) }));
  for (let i = 0; i < 6; i++) {
    await db.ask('seed-' + i, { type: 'send', question: '长记录条目 ' + i + ' ' + 'b'.repeat(1500) }, () => {}, () => {});
  }

  let turn = 0;
  let sawCompressed = false;
  let sawTaskAfterCompression = false;
  let sawFoldedOldTask = false;
  core.replace(generateMessage, ({ messages }) => {
    turn++;
    const toolMsgs = messages.filter((m) => m.role === 'tool');
    if (toolMsgs.some((m) => m.content.includes('omitted') || m.content.includes('partial'))) {
      sawCompressed = true;
      const userPrompt = messages.find((m) => m.role === 'user')?.content ?? '';
      if (userPrompt.includes('当前任务清单') && userPrompt.includes('长链核对') && userPrompt.includes('"id":"s2"')) {
        sawTaskAfterCompression = true;
      }
    }
    if (toolMsgs.some((m) => m.content.includes('较早的清单快照已折叠'))) {
      sawFoldedOldTask = true;
    }
    if (turn === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 't1', name: 'task.manage', arguments: JSON.stringify({ action: 'create', title: '长链核对', steps: '检索历史|读取核对', start: '1' }) }] };
    }
    if (turn === 2) {
      return { model: 'mock', text: '', toolCalls: [{ id: 't2', name: 'history.search', arguments: JSON.stringify({ query: '长记录条目' }) }] };
    }
    if (turn === 3) {
      return { model: 'mock', text: '', toolCalls: [
        { id: 't3', name: 'history.read', arguments: JSON.stringify({ ref: 'r1', limit: 1800 }) },
        { id: 't4', name: 'history.read', arguments: JSON.stringify({ ref: 'r2', limit: 1800 }) },
        { id: 't5', name: 'history.read', arguments: JSON.stringify({ ref: 'r3', limit: 1800 }) },
      ] };
    }
    if (turn === 4) {
      return { model: 'mock', text: '', toolCalls: [{ id: 't6', name: 'task.manage', arguments: JSON.stringify({ action: 'update', complete: 's1', start: 's2' }) }] };
    }
    if (turn === 5) {
      return { model: 'mock', text: '', toolCalls: [{ id: 't7', name: 'history.read', arguments: JSON.stringify({ ref: 'r4', limit: 1800 }) }] };
    }
    if (turn === 6) {
      return { model: 'mock', text: '', toolCalls: [{ id: 't8', name: 'task.manage', arguments: JSON.stringify({ action: 'update', complete: 's2' }) }] };
    }
    return { model: 'mock', text: '长链核对完成。' };
  });

  const res = await db.ask('long', { type: 'send', question: '检索并核对长记录条目' }, () => {}, () => {});
  const ans = res.thread.messages.at(-1)!;
  assert.equal(ans.status, 'complete', ans.error);
  assert.ok(sawCompressed, '应触发工具结果压缩');
  assert.ok(sawTaskAfterCompression, '压缩后模型请求必须仍包含当前有效清单');
  assert.ok(sawFoldedOldTask, '较早的 task.manage 工具快照应被折叠');

  // 重启重新打开同一 SQLite，历史只读且无自动执行
  db.close();
  const reopened = new Conversations(dbPath, () => core);
  try {
    const loaded = reopened.list().find((x) => x.id === 'long');
    assert.equal(loaded?.messages.at(-1)?.run?.tasks?.at(-1)?.status, 'completed');
  } finally {
    reopened.close();
  }
});

test('复现 0/3：模型建单后直接交付正文不更新，保留真实 0/3 且无假完成或额外请求', async (t) => {
  const { core, db } = createEnv(t);
  db.change(db.notebook().revision, { type: 'save', text: '资料甲：9:00-10:00', section: 'memory' });
  let requests = 0;
  core.register(generateMessage, () => {
    requests++;
    if (requests === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'u1', name: 'task.manage', arguments: JSON.stringify({ action: 'create', title: '核对资料', steps: '查记忆|核对时间|给结论', start: '1' }) }] };
    }
    if (requests === 2) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'u2', name: 'memory.search', arguments: '{}' }] };
    }
    return { model: 'mock', text: '已查到资料甲的时间是 9:00-10:00，这里先直接给结论。' };
  });
  const res = await db.ask('unresolved', { type: 'send', question: '查一下资料甲的时间' }, () => {}, () => {});
  const ans = res.thread.messages.at(-1)!;
  assert.equal(ans.status, 'complete');
  assert.equal(requests, 3);
  const task = ans.run!.tasks!.at(-1)!;
  assert.equal(task.status, 'active');
  const summary = summarizeTask(task);
  assert.equal(summary.completed, 0);
  assert.equal(summary.label, '已完成 0/3');
  assert.equal(summary.unresolved, true);
});

test('组合权限：单选 Task、Task+深度研究、拒绝研究、携带本地文件保持边界隔离', async (t) => {
  const { core, db } = createEnv(t);
  core.register(lookupWeb, () => ({ text: '公开说明', model: 'mock', pages: [{ url: 'https://example.org/a', title: '示例' }] }));

  let lastTools: string[] = [];
  core.register(generateMessage, ({ tools }) => {
    lastTools = tools.map((d) => d.id);
    return { model: 'mock', text: '好的' };
  });

  // 1. 单选 Task：不授予联网，也不触发研究
  await db.ask('c1', {
    type: 'send',
    question: '@Task 帮我整理',
    mentions: [{ id: 'manage.task', offset: 0 }],
  }, () => {}, () => {});
  assert.ok(lastTools.includes('task.manage'));
  assert.ok(!lastTools.some((id) => id.startsWith('web.') || id.startsWith('research.')));

  // 2. 同时选 Task 与深度研究：允许联网与研究，Task 仍可用
  const qBoth = '@Task 结合 @深度研究 查资料';
  await db.ask('c2', {
    type: 'send',
    question: qBoth,
    mentions: [
      { id: 'manage.task', offset: qBoth.indexOf('@Task') },
      { id: 'deep_research', offset: qBoth.indexOf('@深度研究') },
    ],
  }, () => {}, () => {});
  assert.ok(lastTools.includes('task.manage'));
  assert.ok(lastTools.includes('web.search'));
  assert.ok(lastTools.includes('research.record'));

  // 3. 携带本地文件 + @Task：允许发送，关闭联网与记忆写入，保留 task.manage
  await db.ask('c3', {
    type: 'send',
    question: '@Task 核对附件',
    mentions: [{ id: 'manage.task', offset: 0 }],
    materials: [{ title: 'schedule.txt', text: '甲场 9:00-10:00' }],
  }, () => {}, () => {});
  assert.ok(lastTools.includes('task.manage'));
  assert.ok(!lastTools.some((id) => id.startsWith('web.') || id === 'memory.save'));

  // 4. 拒绝研究申请后，不联网，但 task.manage 仍可用
  let reqStep = 0;
  let toolsAfterReject: string[] = [];
  core.replace(generateMessage, ({ tools }) => {
    reqStep++;
    if (reqStep === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'ask-r', name: 'tools.request', arguments: JSON.stringify({ id: 'deep_research', reason: '想上网查' }) }] };
    }
    toolsAfterReject = tools.map((d) => d.id);
    return { model: 'mock', text: '不使用联网，按已有资料答复。' };
  });
  let rejected = false;
  await db.ask('c4', {
    type: 'send',
    question: '@Task 查一下',
    mentions: [{ id: 'manage.task', offset: 0 }],
  }, (thread) => {
    const approval = thread.messages.at(-1)?.run?.approval;
    if (approval && !rejected) {
      rejected = true;
      db.control('c4', thread.messages.at(-1)!.run!.id, { type: 'reject', ticket: approval.ticket });
    }
  }, () => {});
  assert.ok(rejected);
  assert.ok(toolsAfterReject.includes('task.manage'));
  assert.ok(!toolsAfterReject.some((id) => id.startsWith('web.')));
});

test('P0：上下文极限压力下当前有效 Task 持续进入每次模型请求，不会静默丢失', async (t) => {
  const { core, db } = createEnv(t);
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });

  // 复现 Codex 场景：6 条长历史（约 1500 中文字符问 + 1500 英文字符答）
  core.register(generateMessage, () => ({ model: 'mock', text: 'E'.repeat(1500) }));
  for (let i = 0; i < 6; i++) {
    await db.ask('hist-' + i, {
      type: 'send',
      question: `历史核对条目${i}：` + '甲乙丙丁戊己庚辛壬癸'.repeat(150),
    }, () => {}, () => {});
  }

  let step = 0;
  let sawReadCompression = false;
  const taskChecks: boolean[] = [];
  core.replace(generateMessage, ({ messages }) => {
    step++;
    if (step >= 3) {
      // 建单并推进到 1/3 后，每一次发给模型的 messages 都必须包含准确当前任务状态
      const userText = messages.find((m) => m.role === 'user')?.content ?? '';
      const hasCurrentTask = userText.includes('当前任务清单') &&
        userText.includes('高压核对任务') &&
        userText.includes('s1') && userText.includes('s2') && userText.includes('s3') &&
        (userText.includes('已完成 1/3') || userText.includes('s1[completed]') || userText.includes('已完成 3/3'));
      taskChecks.push(hasCurrentTask);
    }
    if (messages.some((m) => m.role === 'tool' && m.content.includes('omitted'))) {
      sawReadCompression = true;
    }
    if (step === 1) {
      return {
        model: 'mock', text: '', toolCalls: [{
          id: 'p0-1', name: 'task.manage',
          arguments: JSON.stringify({ action: 'create', title: '高压核对任务', steps: '搜索历史|读取三篇原文|汇总结论', start: '1' }),
        }],
      };
    }
    if (step === 2) {
      return {
        model: 'mock', text: '', toolCalls: [
          { id: 'p0-2', name: 'task.manage', arguments: JSON.stringify({ action: 'update', complete: 's1', start: 's2' }) },
          { id: 'p0-3', name: 'history.search', arguments: JSON.stringify({ query: '历史核对条目', limit: 5 }) },
        ],
      };
    }
    if (step === 3) {
      return {
        model: 'mock', text: '', toolCalls: [
          { id: 'p0-4', name: 'history.read', arguments: JSON.stringify({ ref: 'r1', limit: 1120 }) },
          { id: 'p0-5', name: 'history.read', arguments: JSON.stringify({ ref: 'r2', limit: 1120 }) },
          { id: 'p0-6', name: 'history.read', arguments: JSON.stringify({ ref: 'r3', limit: 1120 }) },
        ],
      };
    }
    if (step === 4) {
      return {
        model: 'mock', text: '', toolCalls: [
          { id: 'p0-7', name: 'task.manage', arguments: JSON.stringify({ action: 'update', complete: 's2,s3' }) },
        ],
      };
    }
    return { model: 'mock', text: '已完成全部高压核对步骤。' };
  });

  // 当前请求附带约 400 个中文字符
  const pressureQuestion = '请结合历史记录核对高压核对任务。' + '这是一段用于模拟真实复杂背景约束的中文说明文字。'.repeat(19);
  const res = await db.ask('pressure', { type: 'send', question: pressureQuestion }, () => {}, () => {});
  const ans = res.thread.messages.at(-1)!;
  assert.equal(ans.status, 'complete', ans.error);
  assert.ok(taskChecks.length >= 3);
  assert.ok(taskChecks.every(Boolean), '高压下每次模型请求都必须实际收到当前任务状态');
  assert.ok(sawReadCompression, '应优先压缩可裁剪的工具结果以保障当前 Task 可见');
  assert.equal(ans.run!.tasks!.at(-1)!.status, 'completed');
});

test('P0：深度研究长链 + 修订 + 恢复场景中当前 Task 持续可见，无法容纳时显式报错不静默丢失', async (t) => {
  const { core, db } = createEnv(t);
  const url = 'https://example.org/spec';
  core.register(lookupWeb, ({ kind }) => ({
    model: 'mock',
    text: kind === 'read' ? '核心事实段落。' + '细则'.repeat(200) : '搜索摘要'.repeat(220),
    pages: [{ title: '规范文档', url }],
  }));

  let step = 0;
  let runId = '';
  let revised = false;
  const sawTaskInResearch: boolean[] = [];
  core.register(generateMessage, ({ messages }) => {
    step++;
    if (step >= 2) {
      const userText = messages.find((m) => m.role === 'user')?.content ?? '';
      sawTaskInResearch.push(userText.includes('当前任务清单') && userText.includes('研究核查清单'));
    }
    if (step === 1) {
      return {
        model: 'mock', text: '', toolCalls: [{
          id: 'rs-1', name: 'task.manage',
          arguments: JSON.stringify({ action: 'create', title: '研究核查清单', steps: '检索来源|读取摘要|总结汇报', start: '1' }),
        }],
      };
    }
    if (step === 2) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'rs-2', name: 'web.read', arguments: JSON.stringify({ text: url }) }] };
    }
    if (step >= 3 && step <= 11) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'rs-' + step, name: 'web.search', arguments: JSON.stringify({ text: '公开查询' + step }) }] };
    }
    if (step === 12 && !revised) {
      revised = true;
      db.control('res-task', runId, { type: 'supplement', text: '只保留核心结论' });
      return { model: 'mock', text: '将被打断' };
    }
    if (step === 13) {
      const userText = messages.find((m) => m.role === 'user')?.content ?? '';
      assert.match(userText, /"outdated":true/);
      return { model: 'mock', text: '', toolCalls: [{ id: 'rs-done', name: 'task.manage', arguments: JSON.stringify({ action: 'update', complete: 's1,s2,s3' }) }] };
    }
    return { model: 'mock', text: '深度研究与任务清单均已完成。' };
  });

  const q = '用 @深度研究 查证 ' + url;
  const res = await db.ask('res-task', {
    type: 'send',
    question: q,
    mentions: [{ id: 'deep_research', offset: q.indexOf('@深度研究') }],
  }, (thread) => { runId = thread.messages.at(-1)!.run!.id; }, () => {});
  const ans = res.thread.messages.at(-1)!;
  assert.equal(ans.status, 'complete', ans.error);
  assert.ok(sawTaskInResearch.length >= 10);
  assert.ok(sawTaskInResearch.every(Boolean), '深度研究与修订的每一步模型请求都应包含当前 Task');

  // 极限超长输入导致必要信息物理无法容纳时，必须明确报 CONTEXT_OVERFLOW，绝不静默丢弃 Task
  let overflowStep = 0;
  core.replace(generateMessage, () => {
    overflowStep++;
    if (overflowStep === 1) {
      return {
        model: 'mock', text: '', toolCalls: [{
          id: 'ov-1', name: 'task.manage',
          arguments: JSON.stringify({ action: 'create', title: '极限清单', steps: '第一项|第二项' }),
        }],
      };
    }
    return { model: 'mock', text: '不应在静默丢失 Task 后继续' };
  });
  const huge = '超长必要用户输入。' + '字'.repeat(8000);
  const ov = await db.ask('overflow', { type: 'send', question: huge }, () => {}, () => {});
  assert.equal(ov.thread.messages.at(-1)!.status, 'error');
  assert.equal(ov.thread.messages.at(-1)!.run!.failure, 'CONTEXT_OVERFLOW');
});

test('P1：通过完整 Chat + Loop 连续两次提交完全相同的 add 不会产生重复步骤', async (t) => {
  const { core, db } = createEnv(t);
  let step = 0;
  const feedbacks: string[] = [];
  core.register(generateMessage, ({ messages }) => {
    step++;
    const last = messages.at(-1)!;
    if (last.role === 'tool') feedbacks.push(last.content);
    if (step === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'dup-1', name: 'task.manage', arguments: JSON.stringify({ action: 'create', title: '场地安排', steps: '查冲突|给建议' }) }] };
    }
    if (step === 2) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'dup-2', name: 'task.manage', arguments: JSON.stringify({ action: 'update', add: '补查场地' }) }] };
    }
    if (step === 3) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'dup-3', name: 'task.manage', arguments: JSON.stringify({ action: 'update', add: '补查场地' }) }] };
    }
    if (step === 4) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'dup-4', name: 'task.manage', arguments: JSON.stringify({ action: 'update', complete: 's1,s2,s3' }) }] };
    }
    return { model: 'mock', text: '已去重并全部完成。' };
  });

  const res = await db.ask('dedupe', { type: 'send', question: '检查场地并补充步骤' }, () => {}, () => {});
  const ans = res.thread.messages.at(-1)!;
  assert.equal(ans.status, 'complete', ans.error);
  const task = ans.run!.tasks!.at(-1)!;
  assert.equal(task.steps.filter((s) => s.title === '补查场地').length, 1);
  assert.equal(task.status, 'completed');
  assert.ok(feedbacks.some((f) => f.includes('重复提交')));
});

test('P0：自动恢复 summary 与手动继续任务 resume 均保留当前 Task 状态', async (t) => {
  const { core, db } = createEnv(t);
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });
  core.register(generateMessage, () => ({ model: 'mock', text: '恢复测试正文' }));
  await db.ask('seed-r', { type: 'send', question: '恢复核对样本：编号 886' }, () => {}, () => {});

  // 1. 模型协议异常触发 summary 恢复时，发给模型的 messages 仍包含当前任务清单
  let step = 0;
  let sawTaskOnSummary = false;
  core.replace(generateMessage, ({ messages }) => {
    step++;
    if (messages.some((m) => m.content.includes('以下是工具返回的参考数据'))) {
      const userText = messages.find((m) => m.role === 'user')?.content ?? '';
      sawTaskOnSummary = userText.includes('当前任务清单') && userText.includes('恢复验证任务') && userText.includes('已完成 1/2');
      return { model: 'mock', text: '已从工具结果恢复总结，并保留未完成项。' };
    }
    if (step === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 's-1', name: 'task.manage', arguments: JSON.stringify({ action: 'create', title: '恢复验证任务', steps: '检索样本|核对结论', start: '1' }) }] };
    }
    if (step === 2) {
      return { model: 'mock', text: '', toolCalls: [
        { id: 's-2', name: 'task.manage', arguments: JSON.stringify({ action: 'update', complete: 's1', start: 's2' }) },
        { id: 's-3', name: 'history.search', arguments: JSON.stringify({ query: '恢复核对样本' }) },
      ] };
    }
    // 触发一次协议格式错误进入 summary 恢复
    return { model: 'mock', text: '', toolCalls: [{ id: '', name: 'unknown.tool', arguments: '{}' }] };
  });
  const rec = await db.ask('rec', { type: 'send', question: '检索恢复核对样本' }, () => {}, () => {});
  assert.equal(rec.thread.messages.at(-1)!.status, 'complete', rec.thread.messages.at(-1)!.error);
  assert.ok(sawTaskOnSummary, 'summary 恢复请求必须包含当前任务清单');

  // 2. 手动 resume 继续任务时，恢复后的第一次请求即包含原清单且后续可继续更新
  let failStep = 0;
  core.replace(generateMessage, () => {
    failStep++;
    if (failStep === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'f-1', name: 'task.manage', arguments: JSON.stringify({ action: 'create', title: '断点续做任务', steps: '步骤一|步骤二', start: '1' }) }] };
    }
    if (failStep === 2) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'f-2', name: 'task.manage', arguments: JSON.stringify({ action: 'update', complete: 's1', start: 's2' }) }] };
    }
    throw new Error('模拟中断');
  });
  const broken = await db.ask('resume-case', { type: 'send', question: '分两步做完' }, () => {}, () => {});
  assert.equal(broken.thread.messages.at(-1)!.status, 'error');

  let sawTaskOnResume = false;
  let resumeStep = 0;
  core.replace(generateMessage, ({ messages }) => {
    resumeStep++;
    const userText = messages.find((m) => m.role === 'user')?.content ?? '';
    if (resumeStep === 1) {
      sawTaskOnResume = userText.includes('当前任务清单') && userText.includes('断点续做任务') && userText.includes('已完成 1/2');
      return { model: 'mock', text: '', toolCalls: [{ id: 'res-2', name: 'task.manage', arguments: JSON.stringify({ action: 'update', complete: 's2' }) }] };
    }
    return { model: 'mock', text: '续做完成。' };
  });
  const resumed = await db.ask('resume-case', { type: 'resume', target: broken.thread.messages[0]!.id }, () => {}, () => {});
  assert.equal(resumed.thread.messages.at(-1)!.status, 'complete', resumed.thread.messages.at(-1)!.error);
  assert.ok(sawTaskOnResume, 'resume 首次请求必须带回当前任务清单');
  assert.equal(resumed.thread.messages.at(-1)!.run!.tasks!.at(-1)!.status, 'completed');
});

test('CHAT-004：收尾与总结恢复不为已隐藏工具预留空间，刚读取的原文与当前 Task 同时保留', async (t) => {
  const { core, db } = createEnv(t);
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });

  // 写入与 CHAT-004 一致的虚构历史记录
  core.register(generateMessage, () => ({ model: 'mock', text: '答'.repeat(1500) }));
  await db.ask('hist-004', {
    type: 'send',
    question: '长记录条目' + '字'.repeat(400) + '核验结论青山绿水' + '文'.repeat(1000),
  }, () => {}, () => {});

  for (const n of [3000, 3500]) {
    let step = 0;
    let finalMessages: readonly { role: string; content: string; callId?: string; toolCalls?: readonly { id: string; name: string }[] }[] = [];
    let finalToolsCount = -1;
    let toolStepSawTools = false;
    core.replace(generateMessage, ({ messages, tools }) => {
      step++;
      if (step <= 7) toolStepSawTools ||= tools.length > 0;
      if (step === 1) {
        return {
          model: 'mock', text: '', toolCalls: [{
            id: 'c1', name: 'task.manage',
            arguments: JSON.stringify({ action: 'create', title: '核对安排', steps: '一|二|三|四|五|六' }),
          }],
        };
      }
      if (step >= 2 && step <= 5) {
        const sid = 's' + (step - 1);
        return {
          model: 'mock', text: '', toolCalls: [{
            id: 'c' + step, name: 'task.manage',
            arguments: JSON.stringify({ action: 'update', complete: sid }),
          }],
        };
      }
      if (step === 6) {
        return {
          model: 'mock', text: '', toolCalls: [{
            id: 'search-1', name: 'history.search',
            arguments: JSON.stringify({ query: '长记录条目' }),
          }],
        };
      }
      if (step === 7) {
        return {
          model: 'mock', text: '', toolCalls: [{
            id: 'read-1', name: 'history.read',
            arguments: JSON.stringify({ ref: 'r1', limit: 1300 }),
          }],
        };
      }
      finalMessages = messages as typeof finalMessages;
      finalToolsCount = tools.length;
      return { model: 'mock', text: '核验结论为青山绿水【r1】。' };
    });

    const res = await db.ask('chat-004-' + n, {
      type: 'send',
      question: '核对长记录' + '字'.repeat(n),
    }, () => {}, () => {});
    const ans = res.thread.messages.at(-1)!;
    assert.equal(ans.status, 'complete', `n=${n}: ${ans.error ?? ''}`);
    assert.ok(toolStepSawTools, `n=${n}: 正常工具阶段应提供工具并计入定义开销`);
    assert.equal(finalToolsCount, 0, `n=${n}: 第 8 步收尾阶段不应再提供工具`);
    assert.ok((ans.context?.used ?? Infinity) <= (ans.context?.available ?? 0), `n=${n}: 不能突破上下文预算`);

    // 确认当前 Task 及其进度（已完成 4/6）存在
    const userPrompt = finalMessages.find((m) => m.role === 'user')?.content ?? '';
    assert.ok(
      userPrompt.includes('当前任务清单') && userPrompt.includes('核对安排') && userPrompt.includes('已完成 4/6'),
      `n=${n}: 最终请求必须保留当前 Task 及 4/6 进度`,
    );

    // 确认 history.read 调用与回执按 callId 准确配对，且状态为 success 并包含唯一标记
    const readCallPresent = finalMessages.some((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.id === 'read-1' && c.name === 'history.read'));
    const readResult = finalMessages.find((m) => m.role === 'tool' && m.callId === 'read-1');
    assert.ok(readCallPresent, `n=${n}: 最终请求应保留 read-1 工具调用`);
    assert.ok(readResult, `n=${n}: 最终请求应保留 read-1 配对回执`);
    const parsed = JSON.parse(readResult.content) as { status: string; data?: { content?: string } };
    assert.equal(parsed.status, 'success', `n=${n}: 读取回执不应被省略`);
    assert.match(parsed.data?.content ?? '', /核验结论青山绿水/, `n=${n}: 读取回执必须保留唯一标记`);
  }

  // 验证无工具的 summary 恢复阶段同样不为未提供工具预留空间，保留刚读到的原文与当前 Task
  let rStep = 0;
  let summaryPrompt = '';
  let summaryToolsCount = -1;
  core.replace(generateMessage, ({ messages, tools }) => {
    rStep++;
    if (messages.some((m) => m.content.includes('以下是工具返回的参考数据'))) {
      summaryToolsCount = tools.length;
      summaryPrompt = JSON.stringify(messages);
      return { model: 'mock', text: '恢复总结：核验结论青山绿水。' };
    }
    if (rStep === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'rs-t1', name: 'task.manage', arguments: JSON.stringify({ action: 'create', title: '核对安排', steps: '一|二|三|四|五|六' }) }] };
    }
    if (rStep === 2) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'rs-s', name: 'history.search', arguments: JSON.stringify({ query: '长记录条目' }) }] };
    }
    if (rStep === 3) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'rs-r', name: 'history.read', arguments: JSON.stringify({ ref: 'r1', limit: 1300 }) }] };
    }
    // 触发一次协议错误进入无工具 summary 恢复
    return { model: 'mock', text: '', toolCalls: [{ id: '', name: 'invalid.tool', arguments: '{}' }] };
  });
  const rec = await db.ask('chat-004-summary', {
    type: 'send',
    question: '核对长记录' + '字'.repeat(3500),
  }, () => {}, () => {});
  assert.equal(rec.thread.messages.at(-1)!.status, 'complete', rec.thread.messages.at(-1)!.error);
  assert.equal(summaryToolsCount, 0);
  assert.match(summaryPrompt, /当前任务清单.*核对安排/);
  assert.match(summaryPrompt, /核验结论青山绿水/);
});
