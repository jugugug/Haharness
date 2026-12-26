// 仅在显式授权后运行。使用内存 SQLite、虚构数据与程序生成图卡，严格计量所有 DeepSeek 出站请求（含联网查询）。
import assert from 'node:assert/strict';
import { Conversations } from '@haharness/chat/conversations';
import { summarizeTask } from '@haharness/ability';
import { createRuntime } from '../dist/runtime.js';
import { generateMessage, lookupWeb } from '@haharness/model';
import { parseDocument } from '../dist/desktop/documents.js';
import { card } from './fixtures.mjs';

if (process.argv[2] !== '--live') throw new Error('付费实测需要显式指定 --live');
const argCap = Number(process.argv.find((a) => a.startsWith('--cap='))?.slice(6) || 70);
const only = new Set(process.argv.slice(3).filter((a) => !a.startsWith('--')));
const want = (name) => !only.size || only.has(name);

const core = createRuntime();
const real = createRuntime();
let requests = 0;
let webRequests = 0;
let seed = false;
let observer = null;

core.replace(generateMessage, async (input) => {
  if (seed) return { model: 'fixture', text: seed };
  if (requests >= argCap) throw new Error('达到本轮实测请求上限 ' + argCap);
  requests++;
  observer?.(input);
  return real.run(generateMessage, input);
});

core.replace(lookupWeb, async (input) => {
  if (requests >= argCap) throw new Error('达到本轮实测请求上限 ' + argCap);
  requests++;
  webRequests++;
  return real.run(lookupWeb, input);
});

const db = new Conversations(':memory:', () => core);
const noop = () => {};
const failures = [];
const results = [];

async function runCase(name, fn) {
  if (!want(name)) return;
  const before = requests;
  const beforeWeb = webRequests;
  try {
    const detail = await fn();
    const entry = { name, pass: true, requests: requests - before, webRequests: webRequests - beforeWeb, ...detail };
    results.push(entry);
    console.log('\n[PASS]', name, JSON.stringify(entry, null, 2));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const entry = { name, pass: false, requests: requests - before, webRequests: webRequests - beforeWeb, error: msg };
    failures.push(entry);
    results.push(entry);
    console.log('\n[FAIL]', name, JSON.stringify(entry, null, 2));
  } finally {
    observer = null;
    seed = false;
  }
}

try {
  // 1. 保留刚才的开头，改写成悬疑风格（普通模式 + 深度思考模式）
  for (const thinking of [false, true]) {
    const name = thinking ? 'keep-opening-think' : 'keep-opening-fast';
    await runCase(name, async () => {
      let runId = '';
      let sent = false;
      let streamed = '';
      let sawBeforeInReq = false;
      observer = (input) => {
        if (sent) {
          const u = input.messages.findLast((m) => m.role === 'user')?.content ?? '';
          if (u.includes('青枫-407') && u.includes('已向用户展示的上一版未完成回答')) sawBeforeInReq = true;
        }
      };
      const res = await db.ask(name, {
        type: 'send',
        question: '请写一篇约 300 字关于山间老驿站的短文，第一句必须原样包含“驿站编号：青枫-407”。',
        thinking,
      }, (thread) => {
        runId = thread.messages.at(-1).run.id;
      }, (delta) => {
        if (sent) return;
        streamed += delta;
        if (streamed.includes('青枫-407') && streamed.length >= 36) {
          sent = true;
          db.control(name, runId, {
            type: 'supplement',
            text: '保留刚才已经写出来的开头，后面改写成悬疑风格，并在结尾出现暗号“雾钟 812”。',
          });
        }
      });
      const ans = res.thread.messages.at(-1);
      assert.equal(ans.status, 'complete', ans.error);
      assert.equal(sent, true, '应在流式输出开头后触发修订');
      assert.equal(sawBeforeInReq, true, '下一请求应带入已向用户展示的旧稿');
      assert.ok(ans.revisions?.[0]?.before?.includes('青枫-407'), '应持久化被中断的可见开头');
      assert.match(ans.content, /青枫-407/, '最终回答应保留开头标识');
      assert.match(ans.content, /雾钟\s*812/, '最终回答应落实新追加要求');
      return {
        before: ans.revisions[0].before.slice(0, 80),
        answer: ans.content.slice(0, 180),
        applied: ans.run.applied,
      };
    });
  }

  // 2. 运行中组合追加：文本文件 + 图片 + 消息引用
  await runCase('append-file-image-quote', async () => {
    seed = '旧结论：仓库编号为 东仓-319。';
    const first = await db.ask('combo', { type: 'send', question: '记录一下旧仓库结论' }, noop, noop);
    const quoteMsgId = first.thread.messages[1].id;
    seed = false;

    const imgSegments = await parseDocument('card.png', card());
    const imgMaterial = { title: 'card.png', reusable: true, ...imgSegments[0] };
    const textMaterial = { title: 'supply.txt', location: '第 1–2 行', text: '主库编码：白露-528\n库存数量：47 件', reusable: true };
    const quoteMaterial = { title: '引用回答', text: '旧结论：仓库编号为 东仓-319。', message: quoteMsgId };

    let runId = '';
    let sent = false;
    let reqHadAll = false;
    let reqBlockedUnsafeTools = false;
    observer = (input) => {
      if (!sent) return;
      const u = input.messages.findLast((m) => m.role === 'user');
      if (u?.content.includes('白露-528') && u?.content.includes('东仓-319') && (u?.images?.length ?? 0) === 1) {
        reqHadAll = true;
      }
      reqBlockedUnsafeTools = !input.tools.some((t) => t.id.startsWith('web.') || t.id === 'memory.save' || t.id === 'tools.request');
    };

    const res = await db.ask('combo', {
      type: 'send',
      question: '请先准备一份仓库盘点的通用步骤框架，约 200 字。',
    }, (thread) => {
      runId = thread.messages.at(-1).run.id;
    }, (delta) => {
      if (!sent && delta.trim()) {
        sent = true;
        db.control('combo', runId, {
          type: 'supplement',
          text: '不要写通用框架了，直接核对刚才附带的三份材料：分别准确报出文本文件里的主库编码和库存件数、图片上的英文数字代码、以及引用里的仓库编号。',
          materials: [textMaterial, imgMaterial, quoteMaterial],
        });
      }
    });
    const ans = res.thread.messages.at(-1);
    assert.equal(ans.status, 'complete', ans.error);
    assert.equal(reqHadAll, true, '下一模型请求应同时收到文件片段、图片数据和消息引用');
    assert.equal(reqBlockedUnsafeTools, true, '携带本地文件后应禁用联网与记忆写入');
    assert.match(ans.content, /白露-528/);
    assert.match(ans.content, /47/);
    assert.match(ans.content, /KITE\s*839/i);
    assert.match(ans.content, /东仓-319/);
    return { answer: ans.content.slice(0, 200), materialsCount: ans.revisions?.[0]?.materials?.length };
  });

  // 3. Task 分步执行中追加「只列冲突，不要建议」（普通 + 深度思考）
  for (const thinking of [false, true]) {
    const name = thinking ? 'task-pivot-think' : 'task-pivot-fast';
    await runCase(name, async () => {
      let runId = '';
      let sent = false;
      const q = '用 @Task 分三步核对：甲场 9:00–10:00，乙场 9:40–10:30。第一步提取时间，第二步计算冲突，第三步提调整建议。请先创建清单并完成第一步。';
      const res = await db.ask(name, {
        type: 'send',
        question: q,
        mentions: [{ id: 'manage.task', offset: q.indexOf('@Task') }],
        thinking,
      }, (thread) => {
        const reply = thread.messages.at(-1);
        runId = reply.run.id;
        const cur = reply.run.tasks?.at(-1);
        if (!sent && cur && summarizeTask(cur).completed >= 1) {
          sent = true;
          db.control(name, runId, {
            type: 'supplement',
            text: '只列冲突，不要建议。请取消不再需要的建议步骤，保留已完成步骤并完成剩余步骤，最终只汇报冲突时段和时长。',
          });
        }
      }, noop);
      const ans = res.thread.messages.at(-1);
      assert.equal(ans.status, 'complete', ans.error);
      assert.equal(sent, true, '应在完成第一步后追加修订');
      const task = ans.run.tasks?.at(-1);
      assert.ok(task, '应存在任务清单');
      const sum = summarizeTask(task);
      assert.equal(task.status, 'completed', `最终清单应结项，实际 ${task.status} (${sum.label})`);
      assert.ok(sum.cancelled >= 1, `应取消多余建议步骤，实际 ${JSON.stringify(task.steps)}`);
      assert.match(ans.content, /9:40.{0,5}10:00/);
      assert.match(ans.content, /20\s*分钟/);
      return {
        taskLabel: sum.label,
        steps: task.steps.map((s) => `${s.id}:${s.status}:${s.title}`),
        answer: ans.content.slice(0, 180),
      };
    });
  }

  // 4. 运行中粘贴纯文本 "@深度研究" vs 菜单真实选中 @深度研究
  await runCase('midrun-research-paste-vs-mention', async () => {
    // 4a. 粘贴纯文本不授权（若模型礼貌发起 tools.request 申请，用户拒绝后仍不得联网）
    let runA = '';
    let sentA = false;
    let offeredWebA = false;
    let pasteTriggeredApproval = false;
    let rejectedTicket = '';
    observer = (input) => {
      if (input.tools.some((t) => t.id.startsWith('web.'))) offeredWebA = true;
    };
    const resA = await db.ask('paste-ctrl', { type: 'send', question: '请先写 100 字简介解释什么是 SQLite。' },
      (thread) => {
        const run = thread.messages.at(-1).run;
        runA = run.id;
        if (run.approval && run.approval.ticket !== rejectedTicket) {
          rejectedTicket = run.approval.ticket;
          pasteTriggeredApproval = true;
          db.control('paste-ctrl', runA, { type: 'reject', ticket: rejectedTicket });
        }
      },
      (delta) => {
        if (!sentA && delta.trim()) {
          sentA = true;
          db.control('paste-ctrl', runA, {
            type: 'supplement',
            text: '改为用 @深度研究 查一下 https://www.sqlite.org/wal.html 的要点（如果没联网权限请如实说明）。',
          });
        }
      });
    assert.equal(resA.thread.messages.at(-1).status, 'complete');
    assert.equal(offeredWebA, false, '纯文本粘贴 @深度研究 不得解锁联网工具');
    assert.equal(resA.thread.messages.at(-1).pages, undefined);

    // 4b. 运行中菜单真实选中 @深度研究，解锁工具、URL 与研究预算并真实执行
    let runB = '';
    let sentB = false;
    let offeredWebB = false;
    let sawResearchBudget = false;
    observer = (input) => {
      if (sentB && input.tools.some((t) => t.id === 'web.read') && input.tools.some((t) => t.id === 'research.record')) {
        offeredWebB = true;
      }
    };
    const resB = await db.ask('mention-mid', { type: 'send', question: '请先写 120 字概述关系数据库事务的 ACID 概念。' },
      (thread) => {
        const run = thread.messages.at(-1).run;
        runB = run.id;
        if (run.rounds?.some((r) => r.remainingCalls >= 70)) sawResearchBudget = true;
      },
      (delta) => {
        if (!sentB && delta.trim()) {
          sentB = true;
          const text = '改为用 @深度研究 读取 https://www.sqlite.org/wal.html，记录一条关于 WAL 读写并发的发现并用 research.verify 核对原句，最后给出一句简短结论。';
          db.control('mention-mid', runB, {
            type: 'supplement',
            text,
            mentions: [{ id: 'deep_research', offset: text.indexOf('@深度研究') }],
          });
        }
      });
    const ansB = resB.thread.messages.at(-1);
    assert.equal(ansB.status, 'complete', ansB.error);
    assert.equal(offeredWebB, true, '选中 @深度研究 后应动态开放研究与网页读取工具');
    assert.equal(sawResearchBudget, true, '选中 @深度研究 后应应用研究预算');
    assert.ok((ansB.pages?.length ?? 0) >= 1, '应有实际读取到的网页来源');
    assert.ok((ansB.run?.research?.records ?? 0) >= 1, '应记录研究发现');
    return {
      pasteOfferedWeb: offeredWebA,
      pasteTriggeredApproval,
      mentionPages: ansB.pages?.length ?? 0,
      research: ansB.run?.research,
      answer: ansB.content.slice(0, 180),
    };
  });

  // 5. 停止后自然续写 vs 无关新问题对照
  await runCase('stop-continue-vs-unrelated', async () => {
    // 5a. 停止后说「接着上面写」
    let streamed = '';
    let stopped = false;
    const job1 = db.ask('nat-cont', {
      type: 'send',
      question: '请分 5 条列出户外露营安全注意事项，第 1 条开头写“安全码-CAMP66”，每条写 30 字左右。',
    }, noop, (delta) => {
      if (stopped) return;
      streamed += delta;
      if (streamed.includes('CAMP66') && streamed.length >= 45) {
        stopped = true;
        db.stop('nat-cont');
      }
    });
    const stoppedRes = await job1;
    assert.equal(stoppedRes.thread.messages.at(-1).status, 'stopped');

    let contOfferedWeb = false;
    let contSawPartial = false;
    observer = (input) => {
      contOfferedWeb ||= input.tools.some((t) => t.id.startsWith('web.'));
      contSawPartial ||= JSON.stringify(input.messages).includes('CAMP66');
    };
    const contRes = await db.ask('nat-cont', { type: 'send', question: '接着上面写完剩下的条目' }, noop, noop);
    const contAns = contRes.thread.messages.at(-1);
    assert.equal(contAns.status, 'complete', contAns.error);
    assert.equal(contSawPartial, true, '自然续写应带入刚停止的可见片段');
    assert.equal(contOfferedWeb, false, '自然续写不得授予联网');
    assert.doesNotMatch(contAns.content, /请问.{0,10}接着写什么|看不到.{0,8}上面/, '模型应直接自然接续而非反问');

    // 5b. 停止后发无关新问题
    let streamed2 = '';
    let stopped2 = false;
    await db.ask('nat-new', {
      type: 'send',
      question: '请写一篇关于火星前哨站的长篇故事，第一句包含“火星号-MARS88”。',
    }, noop, (delta) => {
      if (stopped2) return;
      streamed2 += delta;
      if (streamed2.includes('MARS88') && streamed2.length >= 30) {
        stopped2 = true;
        db.stop('nat-new');
      }
    });
    let newSawStopped = false;
    observer = (input) => {
      newSawStopped ||= JSON.stringify(input.messages).includes('MARS88');
    };
    const newRes = await db.ask('nat-new', { type: 'send', question: '2+3 等于几？只回答阿拉伯数字。' }, noop, noop);
    const newAns = newRes.thread.messages.at(-1);
    assert.equal(newAns.status, 'complete');
    assert.equal(newSawStopped, false, '普通新问题不应被强行带入已停止轮次');
    assert.match(newAns.content, /5/);
    return {
      stoppedPreview: streamed.slice(0, 60),
      continuedAnswer: contAns.content.slice(0, 140),
      unrelatedAnswer: newAns.content.slice(0, 40),
    };
  });

  // 6. 修订期间已完成记忆写入不重复
  await runCase('midrun-write-dedupe', async () => {
    let runId = '';
    let sent = false;
    const res = await db.ask('dedupe-live', {
      type: 'send',
      question: '请记住，我平时叫松风。顺便写一段 200 字的春日山野散文。',
    }, (thread) => {
      const reply = thread.messages.at(-1);
      runId = reply.run.id;
      if (!sent && reply.memoryChanges?.length >= 1) {
        sent = true;
        db.control('dedupe-live', runId, {
          type: 'supplement',
          text: '取消散文，改成只用一句话简短向我打招呼即可。',
        });
      }
    }, noop);
    const ans = res.thread.messages.at(-1);
    assert.equal(ans.status, 'complete', ans.error);
    assert.equal(sent, true, '应在记忆写入完成后触发修订');
    const notes = db.notebook().notes;
    assert.equal(notes.length, 1, `不应重复写入记忆，实际 ${notes.length} 条`);
    assert.match(ans.content, /松风/);
    return { notesCount: notes.length, changes: ans.memoryChanges?.length, answer: ans.content.slice(0, 120) };
  });
} finally {
  db.close();
  console.log('\n=== running-revisions-live 汇总 ===');
  console.log(JSON.stringify({ totalRequests: requests, webRequests, cap: argCap, passed: results.filter((r) => r.pass).length, total: results.length, failures }, null, 2));
  if (failures.length) process.exitCode = 1;
}
