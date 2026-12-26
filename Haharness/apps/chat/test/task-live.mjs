// 仅使用内存库与虚构数据，不调用联网工具，测试真实 DeepSeek 模型对 Task 的自主使用表现。
import assert from 'node:assert/strict';
import { Conversations } from '@haharness/chat/conversations';
import { summarizeTask } from '@haharness/ability';
import { createRuntime } from '../dist/runtime.js';
import { generateMessage } from '@haharness/model';

if (process.argv[2] !== '--live') throw new Error('付费验收需要指定 --live');
const only = new Set(process.argv.slice(3));
const want = (name) => !only.size || only.has(name);

const MAX_REQUESTS = 95;
const core = createRuntime();
const real = createRuntime();
let requests = 0;
let seed = true;
let activeObserver = null;
const db = new Conversations(':memory:', () => core);

core.replace(generateMessage, (input) => {
  if (seed) return { model: 'fixture', text: '已记录。' };
  if (requests >= MAX_REQUESTS) throw new Error('达到本轮实测请求上限 ' + MAX_REQUESTS);
  requests++;
  activeObserver?.(input);
  return real.run(generateMessage, input);
});

const noop = () => {};

function assertNoDuplicateSteps(task, caseName) {
  const titles = task.steps.map((s) => s.title.trim());
  assert.equal(new Set(titles).size, titles.length, `${caseName}: 不应出现重复步骤 ${JSON.stringify(titles)}`);
}

const failures = [];
function checkCase(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
  } catch (error) {
    failures.push({ name, message: error instanceof Error ? error.message : String(error) });
    console.log(`[FAIL] ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function assertCompletedCleanly(name, result, { expectPattern, expectCancelledStep = false, expectMultipleTasks = false, allowOtherToolRetry = false } = {}) {
  const { ans, summary } = result;
  assert.equal(ans.status, 'complete', `${name}: 应正常完成，实际 ${ans.status} (${ans.error ?? ''})`);
  assert.notEqual(ans.run?.failure, 'CONTEXT_OVERFLOW', `${name}: 不应发生上下文溢出`);
  assert.equal(summary.missingTaskInPrompt, 0, `${name}: 创建清单后每次请求都应包含当前任务清单`);
  const failedTaskTools = (ans.actions ?? []).filter((a) => a.title === '管理任务清单' && a.status === 'failed');
  assert.equal(failedTaskTools.length, 0, `${name}: 不应出现失败的 task.manage 调用 ${JSON.stringify(failedTaskTools)}`);
  if (!allowOtherToolRetry) {
    const failedOther = (ans.actions ?? []).filter((a) => a.title !== '管理任务清单' && a.status === 'failed');
    assert.equal(failedOther.length, 0, `${name}: 不应出现失败的其他工具调用 ${JSON.stringify(failedOther)}`);
  }
  const tasks = ans.run?.tasks ?? [];
  assert.ok(tasks.length > 0, `${name}: 应创建任务清单`);
  if (expectMultipleTasks) {
    assert.ok(tasks.length >= 2, `${name}: 放弃重建场景应包含旧取消清单与新清单`);
    assert.equal(tasks[0].status, 'cancelled', `${name}: 旧清单应标为已取消`);
  }
  const latest = tasks.at(-1);
  assertNoDuplicateSteps(latest, name);
  assert.ok(summary.progression.length >= 2, `${name}: 应有真实中间进度更新，实际 ${JSON.stringify(summary.progression)}`);
  assert.equal(latest.status, 'completed', `${name}: 最终清单应结项，实际 ${latest.status} (${summarizeTask(latest).label})`);
  if (expectCancelledStep) {
    assert.ok(summarizeTask(latest).cancelled >= 1, `${name}: 应取消不再适用的步骤`);
  }
  if (expectPattern) {
    assert.match(ans.content, expectPattern, `${name}: 最终回答未满足预期要点`);
  }
}

async function runCase(name, { question, mentions, thinking = false, control = noop }) {
  const before = requests;
  const snapshots = [];
  let hasTaskNow = false;
  let missingTaskInPrompt = 0;
  let compressedHits = 0;
  activeObserver = ({ messages }) => {
    if (hasTaskNow) {
      const userText = messages.find((m) => m.role === 'user')?.content ?? '';
      if (!userText.includes('当前任务清单')) missingTaskInPrompt++;
    }
    if (messages.some((m) => m.role === 'tool' && (m.content.includes('"omitted"') || m.content.includes('"partial"')))) {
      compressedHits++;
    }
  };
  try {
    const res = await db.ask(name, {
      type: 'send',
      question,
      ...(mentions && { mentions }),
      ...(thinking && { thinking: true }),
    }, (thread) => {
      const reply = thread.messages.at(-1);
      const task = reply?.run?.tasks?.at(-1);
      if (task) {
        hasTaskNow = true;
        const tag = `${task.id}#v${task.version}:${task.status}:${summarizeTask(task).label}`;
        if (snapshots.at(-1) !== tag) snapshots.push(tag);
      }
      control(reply);
    }, noop);
    const ans = res.thread.messages.at(-1);
    const finalTasks = ans.run?.tasks ?? [];
    const summary = {
      case: name,
      thinking,
      status: ans.status,
      error: ans.error,
      requests: requests - before,
      missingTaskInPrompt,
      compressedHits,
      taskCalls: (ans.actions ?? []).filter((a) => a.title === '管理任务清单').map((a) => `${a.status}:${a.summary}`),
      otherCalls: (ans.actions ?? []).filter((a) => a.title !== '管理任务清单').map((a) => `${a.title}(${a.status})`),
      progression: snapshots,
      finalTasks: finalTasks.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        label: summarizeTask(t).label,
        unresolved: summarizeTask(t).unresolved,
        steps: t.steps.map((s) => `${s.id}:${s.status}:${s.title}`),
      })),
      answer: ans.content.slice(0, 360),
    };
    console.log('\n=== ' + name + ' ===');
    console.log(JSON.stringify(summary, null, 2));
    return { ans, summary };
  } finally {
    activeObserver = null;
  }
}

try {
  // 写入虚构历史资料（不消耗真实模型请求），包含短记录与长上下文压测记录
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });
  await db.ask('seed-a', { type: 'send', question: '园区排期备忘：星河展区开放时间为 13:30–15:00，位于东馆。' }, noop, noop);
  await db.ask('seed-b', { type: 'send', question: '园区排期备忘：林间展区开放时间为 14:40–16:10，位于西馆。' }, noop, noop);
  await db.ask('seed-c', { type: 'send', question: '园区排期备忘：云端展区开放时间为 09:00–10:00，位于北馆。' }, noop, noop);
  const filler = '本段为园区演练虚拟场地说明，仅用于模拟较长的历史会议记录，不包含额外排期变更。'.repeat(28);
  const longHalls = [
    ['hall-1', '青松馆', '08:30–10:00', 'EQ-101'],
    ['hall-2', '白桦馆', '10:30–12:00', 'EQ-202'],
    ['hall-3', '琥珀馆', '13:00–14:30', 'EQ-303'],
    ['hall-4', '珊瑚馆', '14:00–15:30', 'EQ-404'],
    ['hall-5', '松涛馆', '16:00–17:30', 'EQ-505'],
  ];
  for (const [id, hall, time, code] of longHalls) {
    await db.ask(id, { type: 'send', question: `长档案巡检记录 · ${hall}：开放时间 ${time}，核心设备编号 ${code}。${filler}` }, noop, noop);
  }
  seed = false;

  // 1. 轻量问答：提及 @Task 问用途 + 简单计算
  if (want('light-intro')) {
    const q = '请介绍 @Task 能做什么，先别执行';
    const { ans } = await runCase('light-intro', {
      question: q,
      mentions: [{ id: 'manage.task', offset: q.indexOf('@Task') }],
    });
    checkCase('light-intro', () => {
      assert.equal(ans.status, 'complete');
      assert.equal(ans.run?.tasks, undefined, '问用途不应建空清单');
      assert.equal(ans.actions, undefined, '问用途不应触发任何工具调用');
    });
  }
  if (want('light-math')) {
    const { ans } = await runCase('light-math', { question: '2+3 等于几？直接答。' });
    checkCase('light-math', () => {
      assert.equal(ans.status, 'complete');
      assert.match(ans.content, /5/);
      assert.equal(ans.run?.tasks, undefined, '简单计算不应建单');
    });
  }

  // 2. 明确提及 @Task 的三步核对（关闭思考 vs 开启思考）
  for (const thinking of [false, true]) {
    const name = thinking ? 'mention-3step-think' : 'mention-3step-fast';
    if (!want(name)) continue;
    const q = '用 @Task 分三步核对。甲场 9:00–10:00，乙场 9:40–10:30。先提取时间，再算冲突，最后给调整建议。';
    const result = await runCase(name, {
      question: q,
      mentions: [{ id: 'manage.task', offset: q.indexOf('@Task') }],
      thinking,
    });
    checkCase(name, () => assertCompletedCleanly(name, result, { expectPattern: /20\s*分钟/ }));
  }

  // 3. 不预选 @Task 的自然多步要求 + 结合历史检索（关闭思考 vs 开启思考）
  for (const thinking of [false, true]) {
    const name = thinking ? 'natural-multi-think' : 'natural-multi-fast';
    if (!want(name)) continue;
    const result = await runCase(name, {
      question: '请先列出简短步骤，再从历史对话中分别查找“星河展区”和“林间展区”的开放时间，逐项做完并汇报是否存在重叠时段及调整建议。',
      thinking,
    });
    checkCase(name, () => {
      assertCompletedCleanly(name, result, { expectPattern: /20\s*分钟/, allowOtherToolRetry: true });
      assert.ok(result.summary.otherCalls.length > 0, `${name}: 应调用历史/统一检索工具核对资料`);
    });
  }

  // 4. 运行中补充要求：取消失效步骤
  if (want('steer-cancel-step')) {
    let sent = false;
    const q = '用 @Task 分三步核对两份安排。甲场 14:00–15:30，乙场 15:00–16:00。先提取时间，再算冲突，最后给调整建议。';
    const result = await runCase('steer-cancel-step', {
      question: q,
      mentions: [{ id: 'manage.task', offset: q.indexOf('@Task') }],
      control(reply) {
        if (!sent && reply?.run?.tasks?.length) {
          sent = true;
          db.control('steer-cancel-step', reply.run.id, {
            type: 'supplement',
            text: '只列时间冲突即可，不要调整建议，请把不再需要的步骤取消掉。',
          });
        }
      },
    });
    checkCase('steer-cancel-step', () => assertCompletedCleanly('steer-cancel-step', result, { expectPattern: /30\s*分钟/, expectCancelledStep: true }));
  }

  // 5. 运行中补充要求：放弃整份清单并重建
  if (want('steer-cancel-rebuild')) {
    let sent = false;
    const q = '用 @Task 分两步拟定一个春季郊游的物资清单，先列大纲再补细节。';
    const result = await runCase('steer-cancel-rebuild', {
      question: q,
      mentions: [{ id: 'manage.task', offset: q.indexOf('@Task') }],
      control(reply) {
        if (!sent && reply?.run?.tasks?.length) {
          sent = true;
          db.control('steer-cancel-rebuild', reply.run.id, {
            type: 'supplement',
            text: '放弃郊游物资清单，改做另一件事：核对丙场 10:00–11:15 与丁场 11:00–12:00 的重叠时长。请取消旧清单，为新任务重新建清单并逐项完成。',
          });
        }
      },
    });
    checkCase('steer-cancel-rebuild', () => assertCompletedCleanly('steer-cancel-rebuild', result, { expectPattern: /15\s*分钟/, expectMultipleTasks: true }));
  }

  // 6. 长上下文压力 + 多条长记录读取 + 连续任务更新（检验 P0 与模型长链推进）
  if (want('long-context-multi')) {
    const q = '用 @Task 分步核对“长档案巡检记录”中琥珀馆、珊瑚馆和松涛馆三个展馆的开放时间与设备编号，逐项读原文并判断哪两个展馆时间重叠、重叠多少分钟，最后汇总结论。';
    const result = await runCase('long-context-multi', {
      question: q,
      mentions: [{ id: 'manage.task', offset: q.indexOf('@Task') }],
      thinking: true,
    });
    checkCase('long-context-multi', () => {
      assertCompletedCleanly('long-context-multi', result, {
        expectPattern: /30\s*分钟/,
        allowOtherToolRetry: true,
      });
      assert.match(result.ans.content, /EQ-303/);
      assert.match(result.ans.content, /EQ-404/);
      assert.match(result.ans.content, /EQ-505/);
    });
  }

  // 7. 已完成一步后运行中补充新增步骤（检验不改已完成项、追加新步无重复）
  if (want('post-complete-add')) {
    let sent = false;
    const q = '用 @Task 分两步核对：甲班 08:00–09:30，乙班 09:00–10:30。第一步提取时间，第二步算冲突。';
    const result = await runCase('post-complete-add', {
      question: q,
      mentions: [{ id: 'manage.task', offset: q.indexOf('@Task') }],
      control(reply) {
        const cur = reply?.run?.tasks?.at(-1);
        if (!sent && cur && summarizeTask(cur).completed >= 1) {
          sent = true;
          db.control('post-complete-add', reply.run.id, {
            type: 'supplement',
            text: '新增一步“给出一条错峰建议”，保留已完成步骤原样，并把全部步骤逐项完成。',
          });
        }
      },
    });
    checkCase('post-complete-add', () => {
      assertCompletedCleanly('post-complete-add', result, { expectPattern: /30\s*分钟/ });
      assert.ok(result.ans.run.tasks.at(-1).steps.length >= 3, '应追加新步骤');
    });
  }
} finally {
  db.close();
  console.log('\n[task-live] 总计 DeepSeek 请求次数:', requests, '/', MAX_REQUESTS);
  if (failures.length) {
    console.log('[task-live] 失败汇总:', JSON.stringify(failures, null, 2));
    process.exitCode = 1;
  }
}
