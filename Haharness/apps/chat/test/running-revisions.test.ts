import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHacore } from '@haharness/hacore';
import { generateMessage, lookupWeb, ModelError, type MessageInput, type TextMessage } from '@haharness/model';
import { boundedLoop, runLoop } from '@haharness/loop';
import { summarizeTask } from '@haharness/ability';
import { Conversations, restoreRecoveredParts, validateMaterials } from '@haharness/chat/conversations';
import { DatabaseSync } from 'node:sqlite';
import { sqliteMemory } from '@haharness/memory';

const noop = () => {};
const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function createEnv(t: TestContext, path = ':memory:') {
  const core = createHacore();
  core.register(runLoop, boundedLoop);
  core.register(lookupWeb, () => { throw new Error('本用例未声明网页查询'); });
  const db = new Conversations(path, () => core);
  t.after(() => db.close());
  return { core, db };
}

test('CHAT-006: 保留刚才的开头并拦截迟到输出；停止后自然续写与无关新问题对照且不继承旧权限', async (t) => {
  const { core, db } = createEnv(t);
  let step = 0;
  let runId = '';
  const requests: MessageInput[] = [];
  const arrived = Promise.withResolvers<void>();
  const releaseOld = Promise.withResolvers<void>();
  const emitted: string[] = [];

  core.register(generateMessage, async (input) => {
    requests.push(input);
    step++;
    if (step === 1) {
      input.onDelta?.('【开头标识-ALPHA901】暴雨夜里，灯塔的光柱忽然熄灭。');
      arrived.resolve();
      await releaseOld.promise;
      input.onDelta?.('迟到碎片-SHOULD-NOT-LEAK');
      return { model: 'mock', text: '旧版本完整文本' };
    }
    return { model: 'mock', text: '【开头标识-ALPHA901】暴雨夜里，灯塔的光柱忽然熄灭。值班日志最后一页写着失踪者的名字。' };
  });

  const job = db.ask('story', { type: 'send', question: '写一个灯塔故事，开头含【开头标识-ALPHA901】' },
    (thread) => { runId = thread.messages.at(-1)!.run!.id; },
    (delta) => emitted.push(delta));
  await arrived.promise;
  db.control('story', runId, { type: 'supplement', text: '保留刚才的开头，后面改成悬疑风格' });
  releaseOld.resolve();
  const res = await job;
  const reply = res.thread.messages.at(-1)!;

  assert.equal(reply.status, 'complete');
  assert.equal(reply.revisions?.length, 1);
  assert.equal(reply.revisions![0]!.before, '【开头标识-ALPHA901】暴雨夜里，灯塔的光柱忽然熄灭。');
  assert.equal(reply.revisions![0]!.submitted, true);
  assert.equal(reply.run!.applied, 1);
  assert.doesNotMatch(reply.content, /迟到碎片/);
  assert.ok(!emitted.some((chunk) => chunk.includes('迟到碎片')));

  // 检查第 2 次模型请求：明确包含可见旧稿、区分新要求，不含迟到输出
  const secondPrompt = requests[1]!.messages.find((m) => m.role === 'user')!.content;
  assert.match(secondPrompt, /已向用户展示的上一版未完成回答/);
  assert.match(secondPrompt, /开头标识-ALPHA901/);
  assert.match(secondPrompt, /保留刚才的开头，后面改成悬疑风格/);
  assert.doesNotMatch(secondPrompt, /迟到碎片/);

  // 对照 1：主动停止带联网的轮次后，直接发无关新问题 -> 不应强制续写也不得带入停止轮或联网权限
  const stopArrived = Promise.withResolvers<void>();
  let firstStop1 = true;
  core.replace(generateMessage, async (input) => {
    requests.push(input);
    if (firstStop1) {
      firstStop1 = false;
      input.onDelta?.('秋风起兮白云飞，标志-POEM42');
      stopArrived.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    }
    return { model: 'mock', text: '5' };
  });
  const stoppedJob = db.ask('ctrl-unrelated', { type: 'send', question: '写一首长诗', web: true }, noop, noop);
  await stopArrived.promise;
  db.stop('ctrl-unrelated');
  const stoppedThread = (await stoppedJob).thread;
  assert.equal(stoppedThread.messages.at(-1)!.status, 'stopped');

  const unrelated = await db.ask('ctrl-unrelated', { type: 'send', question: '2+3等于几' }, noop, noop);
  assert.equal(unrelated.thread.messages.at(-1)!.status, 'complete');
  const unrelatedReq = requests.at(-1)!;
  assert.doesNotMatch(JSON.stringify(unrelatedReq.messages), /标志-POEM42/);
  assert.ok(!unrelatedReq.tools.some((tool) => tool.id.startsWith('web.')));

  // 对照 2：停止后直接说「接着上面写」-> 模型按需获得最近未完成可见正文，但不恢复旧联网或写入权限
  const stopArrived2 = Promise.withResolvers<void>();
  let firstStop2 = true;
  core.replace(generateMessage, async (input) => {
    requests.push(input);
    if (firstStop2) {
      firstStop2 = false;
      input.onDelta?.('海面起雾，标志-POEM99');
      stopArrived2.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    }
    return { model: 'mock', text: '潮声迫近孤塔。' };
  });
  const stoppedJob2 = db.ask('ctrl-continue', {
    type: 'send',
    question: '请记住写一首灯塔长诗',
    web: true,
  }, noop, noop);
  await stopArrived2.promise;
  db.stop('ctrl-continue');
  await stoppedJob2;

  // 关闭自动学习，验证自然「接着上面写」不会凭原问题继承显式写入或联网授权（即便模型尝试保存，未经确认绝不自动落库）
  db.change(db.notebook().revision, { type: 'options', key: 'learn', value: false });
  let contStep = 0;
  core.replace(generateMessage, (input) => {
    requests.push(input);
    contStep++;
    if (contStep === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'try-save', name: 'memory.save', arguments: JSON.stringify({ text: '写一首灯塔长诗' }) }] };
    }
    return { model: 'mock', text: '潮声迫近孤塔。' };
  });
  let contApprovals = 0;
  await db.ask('ctrl-continue', { type: 'send', question: '接着上面写' }, (thread) => {
    const run = thread.messages.at(-1)?.run;
    if (run?.approval) {
      contApprovals++;
      db.control('ctrl-continue', run.id, { type: 'reject', ticket: run.approval.ticket });
    }
  }, noop);
  const contReq = requests.at(-2)!;
  assert.match(JSON.stringify(contReq.messages), /最近未完成的本会话问答仅供按需接续/);
  assert.match(JSON.stringify(contReq.messages), /标志-POEM99/);
  assert.ok(!contReq.tools.some((tool) => tool.id.startsWith('web.')), '自然续写不得恢复旧联网授权');
  assert.equal(contApprovals, 1, '关闭自动了解时自然续写尝试写入必须要求用户确认');
  assert.equal(db.notebook().notes.length, 0, '自然续写未经确认不得凭旧问题自动落库');

  // 对照 3：停止轮若携带仅本轮文件或被删除，自然续写不重放该文件
  const stopArrived3 = Promise.withResolvers<void>();
  let firstStop3 = true;
  core.replace(generateMessage, async (input) => {
    requests.push(input);
    if (firstStop3) {
      firstStop3 = false;
      input.onDelta?.('已读到开头');
      stopArrived3.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    }
    return { model: 'mock', text: '继续' };
  });
  const onceJob = db.ask('ctrl-once', {
    type: 'send',
    question: '读这份仅本轮机密',
    materials: [{ title: 'secret.txt', text: 'SECRET-ONCE-ONLY-TOKEN', reusable: false }],
  }, noop, noop);
  await stopArrived3.promise;
  db.stop('ctrl-once');
  const onceThread = (await onceJob).thread;
  await db.ask('ctrl-once', { type: 'send', question: '继续' }, noop, noop);
  const onceContReq = requests.at(-1)!;
  assert.doesNotMatch(JSON.stringify(onceContReq.messages), /SECRET-ONCE-ONLY-TOKEN/);

  // 删除文件后再说继续 -> 整轮已 detached，不带入未完成正文
  db.detach('ctrl-once', onceThread.messages[0]!.id, 0);
  const stopArrived4 = Promise.withResolvers<void>();
  let firstStop4 = true;
  core.replace(generateMessage, async (input) => {
    requests.push(input);
    if (firstStop4) {
      firstStop4 = false;
      input.onDelta?.('文件摘录-SECRET-DETACH');
      stopArrived4.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    }
    return { model: 'mock', text: '好的' };
  });
  const detachJob = db.ask('ctrl-detach', {
    type: 'send',
    question: '待删除文件问题',
    materials: [{ title: 'temp.txt', text: 'RAW-TEMP-BODY', reusable: true }],
  }, noop, noop);
  await stopArrived4.promise;
  db.stop('ctrl-detach');
  const detachThread = (await detachJob).thread;
  db.detach('ctrl-detach', detachThread.messages[0]!.id, 0);
  await db.ask('ctrl-detach', { type: 'send', question: '继续' }, noop, noop);
  assert.doesNotMatch(JSON.stringify(requests.at(-1)!.messages), /文件摘录-SECRET-DETACH|RAW-TEMP-BODY/);
});

test('CHAT-006: 逐项和组合追加文件、图片、引用，校验删除/仅本轮/超限，突破 2000 字与第 8 次旧限', async (t) => {
  const { core, db } = createEnv(t);
  let step = 0;
  let runId = '';
  const requests: MessageInput[] = [];

  // 先建立一轮已完成历史用于引用
  core.register(generateMessage, () => ({ model: 'mock', text: '历史参考正文-REF77' }));
  const firstTurn = await db.ask('mats', { type: 'send', question: '先聊点背景' }, noop, noop);
  const quoteSourceId = firstTurn.thread.messages[1]!.id;

  const gate = Promise.withResolvers<void>();
  core.replace(generateMessage, async (input) => {
    requests.push(input);
    step++;
    if (step === 1) {
      gate.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    }
    return { model: 'mock', text: '已结合全部资料回复' };
  });

  const job = db.ask('mats', { type: 'send', question: '开始整理方案' },
    (thread) => { runId = thread.messages.at(-1)!.run!.id; }, noop);
  await gate.promise;

  // 追加 1：可复用文件 + 图片 + 消息引用组合，同时覆盖 > 2000 字文本
  const longText = '请结合以下补充材料核对：' + '详'.repeat(2300);
  db.control('mats', runId, {
    type: 'supplement',
    text: longText,
    materials: [
      { title: 'reusable-rev.txt', location: '第 1–5 行', text: '可复用追加片段-REV-FILE', reusable: true },
      { title: 'once-rev.txt', location: '第 1 行', text: '仅本轮追加片段-ONCE-ONLY', reusable: false },
      { title: 'shot.png', location: '1 × 1 · 首帧', text: '图卡首帧', imageUrl: tinyPng, reusable: true },
      { title: '引用回答', text: '历史参考正文-REF77', message: quoteSourceId },
    ],
  });

  // 累计超限拦截：再追加 5 张图（或 >12000 字）应在生效前报错，不破坏原任务
  assert.throws(() => db.control('mats', runId, {
    type: 'supplement',
    text: '再加太多图片',
    materials: [
      { title: 'a.png', text: '1', imageUrl: tinyPng },
      { title: 'b.png', text: '2', imageUrl: tinyPng },
      { title: 'c.png', text: '3', imageUrl: tinyPng },
      { title: 'd.png', text: '4', imageUrl: tinyPng },
    ],
  }), /超过 4 张/);

  assert.throws(() => db.control('mats', runId, {
    type: 'supplement',
    text: '再加超长上下文',
    materials: [{ title: 'huge.txt', text: '大'.repeat(12000) }],
  }), /12,000 字/);

  const res = await job;
  const reply = res.thread.messages.at(-1)!;
  assert.equal(reply.status, 'complete', reply.error);

  const req = requests[1]!;
  const userMsg = req.messages.findLast((m): m is TextMessage => m.role === 'user')!;
  assert.match(userMsg.content, /可复用追加片段-REV-FILE/);
  assert.match(userMsg.content, /仅本轮追加片段-ONCE-ONLY/);
  assert.match(userMsg.content, /历史参考正文-REF77/);
  assert.match(userMsg.content, /详{2300}/);
  assert.deepEqual(userMsg.images, [tinyPng]);
  // 携带本地文件后，自动关闭记忆写入与联网能力申请
  assert.ok(!req.tools.some((tool) => tool.id === 'memory.save' || tool.id === 'tools.request' || tool.id.startsWith('web.')));

  // 下一轮追问：仅 reusable=true 的修订文件和图片自动复用，once-only 不泄露
  let nextReq!: MessageInput;
  core.replace(generateMessage, (input) => { nextReq = input; return { model: 'mock', text: '续答' }; });
  const follow = await db.ask('mats', { type: 'send', question: '再核对一下刚才的图片和文件' }, noop, noop);
  const followUser = nextReq.messages.findLast((m): m is TextMessage => m.role === 'user')!;
  assert.match(followUser.content, /可复用追加片段-REV-FILE/);
  assert.doesNotMatch(followUser.content, /仅本轮追加片段-ONCE-ONLY/);
  assert.deepEqual(followUser.images, [tinyPng]);
  assert.equal(follow.thread.messages.at(-1)!.reused?.length, 2);

  // 关闭修订文件的复用开关 -> 下一轮不再带入
  const revId = reply.revisions![0]!.id;
  const turnUserId = res.thread.messages[2]!.id;
  db.annotate('mats', turnUserId, { type: 'reuse', index: 0, enabled: false, revision: revId });
  db.annotate('mats', turnUserId, { type: 'reuse', index: 2, enabled: false, revision: revId });
  await db.ask('mats', { type: 'send', question: '现在还能看到吗' }, noop, noop);
  const afterDisable = nextReq.messages.findLast((m): m is TextMessage => m.role === 'user')!;
  assert.doesNotMatch(afterDisable.content, /可复用追加片段-REV-FILE/);
  assert.equal(afterDisable.images, undefined);

  // 删除修订中的本地副本 -> 整段派生历史退出上下文
  db.detach('mats', turnUserId, 0, revId);
  await db.ask('mats', { type: 'send', question: '删掉之后呢' }, noop, noop);
  assert.doesNotMatch(JSON.stringify(nextReq.messages), /可复用追加片段-REV-FILE|已结合全部资料回复/);

  // 验证超过第 8 次（连续 10 次修订）仍可在总步数预算内正常工作，且不无限重放过早旧稿
  let multiStep = 0;
  let multiRun = '';
  let lastMultiPrompt = '';
  core.replace(generateMessage, (input) => {
    multiStep++;
    lastMultiPrompt = input.messages.findLast((m) => m.role === 'user')!.content;
    if (multiStep <= 10) {
      input.onDelta?.(`第${multiStep}版旧稿` + '文'.repeat(300));
      db.control('many-rev', multiRun, { type: 'supplement', text: `第 ${multiStep} 次修订要求` });
      return { model: 'mock', text: '已中断' };
    }
    return { model: 'mock', text: '全部 10 次修订完成' };
  });
  const manyRes = await db.ask('many-rev', { type: 'send', question: '初始要求' },
    (thread) => { multiRun = thread.messages.at(-1)!.run!.id; }, noop);
  const manyReply = manyRes.thread.messages.at(-1)!;
  assert.equal(manyReply.status, 'complete', manyReply.error);
  assert.equal(manyReply.revisions?.length, 10);
  assert.equal(manyReply.run!.applied, 10);
  assert.match(lastMultiPrompt, /第 10 次修订要求/);
  assert.match(lastMultiPrompt, /第10版旧稿/);
  // 最早的旧稿（第 1 版）被预算裁剪，不无限重放
  assert.doesNotMatch(lastMultiPrompt, /第1版旧稿/);
});

test('CHAT-006: 运行中选中 @深度研究 vs 粘贴同名文本、拒绝后再次申请、文件冲突双向与旧票据失效', async (t) => {
  const { core, db } = createEnv(t);
  const targetUrl = 'https://example.org/midrun-spec';
  const webReads: string[] = [];
  core.replace(lookupWeb, ({ text }) => {
    webReads.push(text);
    return { model: 'mock', text: '中段新增链接的公开摘要内容', pages: [{ title: '中段页面', url: targetUrl }] };
  });

  // 1. 普通任务途中：先拒绝模型申请 -> 粘贴纯文本 "@深度研究" 无效且不再触发申请 -> 菜单选中 @深度研究 生效并解锁网址与研究预算
  let step = 0;
  let runId = '';
  let capturedTicket = '';
  const offeredTools: string[][] = [];
  const remainingCalls: number[] = [];
  let approvalAction: 'reject' | 'revise' = 'reject';
  const waitApproval = Promise.withResolvers<void>();

  core.register(generateMessage, (input) => {
    step++;
    offeredTools.push(input.tools.map((d) => d.id));
    if (step === 1) {
      return {
        model: 'mock', text: '',
        toolCalls: [{ id: 'req-1', name: 'tools.request', arguments: JSON.stringify({ id: 'deep_research', reason: '想查公开规范' }) }],
      };
    }
    if (step === 2) {
      // 拒绝后发送纯文本 "@深度研究"（无 mentions）-> 不应解锁联网，也不应再提供 tools.request
      db.control('ability-mid', runId, { type: 'supplement', text: '还是用 @深度研究 读一下 ' + targetUrl });
      return { model: 'mock', text: '中断' };
    }
    if (step === 3) {
      // 确认纯文本修订未授权后，再通过菜单真实选中 @深度研究
      const text = '这次正式选中 @深度研究 查证 ' + targetUrl;
      db.control('ability-mid', runId, {
        type: 'supplement',
        text,
        mentions: [{ id: 'deep_research', offset: text.indexOf('@深度研究') }],
      });
      return { model: 'mock', text: '中断2' };
    }
    if (step === 4) {
      return {
        model: 'mock', text: '',
        toolCalls: [{ id: 'read-mid', name: 'web.read', arguments: JSON.stringify({ text: targetUrl }) }],
      };
    }
    return { model: 'mock', text: '已核对中段链接。' };
  });

  const r1 = await db.ask('ability-mid', { type: 'send', question: '帮我查一下这个规范' }, (thread) => {
    const run = thread.messages.at(-1)!.run!;
    runId = run.id;
    const round = run.rounds?.at(-1);
    if (round) remainingCalls.push(round.remainingCalls);
    if (run.approval && !capturedTicket) {
      capturedTicket = run.approval.ticket;
      if (approvalAction === 'reject') {
        db.control('ability-mid', run.id, { type: 'reject', ticket: capturedTicket });
      }
      waitApproval.resolve();
    }
  }, noop);

  const ans1 = r1.thread.messages.at(-1)!;
  assert.equal(ans1.status, 'complete', ans1.error);
  // Step 1: 未授权，有 tools.request，无 web.search
  assert.ok(offeredTools[0]!.includes('tools.request') && !offeredTools[0]!.includes('web.search'));
  // Step 2 (拒绝后): 无 tools.request，无 web.search
  assert.ok(!offeredTools[1]!.includes('tools.request') && !offeredTools[1]!.includes('web.search'));
  // Step 3 (纯文本粘贴 "@深度研究" 后): 仍无 tools.request，仍无 web.search！
  assert.ok(!offeredTools[2]!.includes('tools.request') && !offeredTools[2]!.includes('web.search'));
  // Step 4 (菜单真实选中 @深度研究 后): 解锁 web.search, web.read, research.record，且 URL 生效、预算扩容至 80
  assert.ok(offeredTools[3]!.includes('web.search') && offeredTools[3]!.includes('research.record'));
  assert.deepEqual(webReads, [targetUrl]);
  assert.ok(ans1.run!.rounds!.some((rd) => rd.remainingCalls >= 79));
  // 旧票据已失效
  assert.throws(() => db.control('ability-mid', runId, { type: 'approve', ticket: capturedTicket }));

  // 历史提及在重新生成时不得重新授权
  let regenTools: string[] = [];
  core.replace(generateMessage, ({ tools }) => { regenTools = tools.map((d) => d.id); return { model: 'mock', text: '重生成' }; });
  await db.ask('ability-mid', { type: 'regenerate', target: r1.thread.messages[0]!.id }, noop, noop);
  assert.ok(!regenTools.includes('web.search') && !regenTools.includes('research.record'));

  // 2. 双向文件 <-> 联网冲突校验（生效前拒绝，不中断原任务、不丢原权限）
  const onlineGate = Promise.withResolvers<void>();
  const onlineDone = Promise.withResolvers<void>();
  let onlineRun = '';
  core.replace(generateMessage, async () => {
    onlineGate.resolve();
    await onlineDone.promise;
    return { model: 'mock', text: '联网任务继续完成' };
  });
  const onlineJob = db.ask('conflict-net', { type: 'send', question: '联网查资料', web: true },
    (thread) => { onlineRun = thread.messages.at(-1)!.run!.id; }, noop);
  await onlineGate.promise;
  assert.throws(() => db.control('conflict-net', onlineRun, {
    type: 'supplement',
    text: '补充本地文件',
    materials: [{ title: 'local.txt', text: '私有本地内容' }],
  }), /已启用联网/);
  onlineDone.resolve();
  const onlineAns = (await onlineJob).thread.messages.at(-1)!;
  assert.equal(onlineAns.status, 'complete');
  assert.equal(onlineAns.revisions, undefined);

  const fileGate = Promise.withResolvers<void>();
  const fileDone = Promise.withResolvers<void>();
  let fileRun = '';
  core.replace(generateMessage, async () => {
    fileGate.resolve();
    await fileDone.promise;
    return { model: 'mock', text: '文件任务继续完成' };
  });
  const fileJob = db.ask('conflict-file', {
    type: 'send',
    question: '分析这份文档',
    materials: [{ title: 'doc.txt', text: '机密正文' }],
  }, (thread) => { fileRun = thread.messages.at(-1)!.run!.id; }, noop);
  await fileGate.promise;
  const badMentionText = '请用 @深度研究 查证';
  assert.throws(() => db.control('conflict-file', fileRun, {
    type: 'supplement',
    text: badMentionText,
    mentions: [{ id: 'deep_research', offset: badMentionText.indexOf('@深度研究') }],
  }), /已包含本地文件/);
  assert.throws(() => db.control('conflict-file', fileRun, {
    type: 'supplement',
    text: '顺便联网查一下',
    web: true,
  }), /已包含本地文件/);
  fileDone.resolve();
  const fileAns = (await fileJob).thread.messages.at(-1)!;
  assert.equal(fileAns.status, 'complete');
  assert.equal(fileAns.revisions, undefined);

  // 3. 等待审批期间修订使旧票据失效，且不误判为用户永久拒绝
  let pendingTicket = '';
  let pStep = 0;
  let offeredAfterRevise: string[] = [];
  core.replace(generateMessage, ({ tools }) => {
    pStep++;
    if (pStep === 1) {
      return {
        model: 'mock', text: '',
        toolCalls: [{ id: 'ask-p', name: 'tools.request', arguments: JSON.stringify({ id: 'deep_research', reason: '查证' }) }],
      };
    }
    offeredAfterRevise = tools.map((d) => d.id);
    return { model: 'mock', text: '已按新方向完成' };
  });
  const pJob = db.ask('approval-rev', { type: 'send', question: '查一个公开问题' }, (thread) => {
    const run = thread.messages.at(-1)!.run!;
    if (run.approval && !pendingTicket) {
      pendingTicket = run.approval.ticket;
      db.control('approval-rev', run.id, { type: 'supplement', text: '先只给本地分析框架' });
      assert.throws(() => db.control('approval-rev', run.id, { type: 'approve', ticket: pendingTicket }), /过期/);
    }
  }, noop);
  const pAns = (await pJob).thread.messages.at(-1)!;
  assert.equal(pAns.status, 'complete');
  // 因为是被修订取消而非用户拒绝，tools.request 在新修订中仍保持可申请状态
  assert.ok(offeredAfterRevise.includes('tools.request'));
  assert.ok(!offeredAfterRevise.includes('web.search'));
});

test('CHAT-006: Task 分步提取后追加“只列冲突，不要建议”保留已完成步、取消多余步；修订期间写入不重复', async (t) => {
  const { core, db } = createEnv(t);
  let step = 0;
  let runId = '';
  let sentRevision = false;

  core.register(generateMessage, () => {
    step++;
    if (step === 1) {
      return {
        model: 'mock', text: '',
        toolCalls: [{
          id: 'tk-1', name: 'task.manage',
          arguments: JSON.stringify({
            action: 'create',
            title: '活动时间冲突核对',
            steps: '提取甲场和乙场时间|计算重叠冲突|提出调整建议',
            start: '1',
          }),
        }],
      };
    }
    if (step === 2) {
      return {
        model: 'mock', text: '',
        toolCalls: [{
          id: 'tk-2', name: 'task.manage',
          arguments: JSON.stringify({ action: 'update', complete: 's1', start: 's2' }),
        }],
      };
    }
    if (step === 3) {
      // 收到“只列冲突，不要建议”后：保留已完成 s1，取消 s3，完成 s2
      return {
        model: 'mock', text: '',
        toolCalls: [{
          id: 'tk-3', name: 'task.manage',
          arguments: JSON.stringify({ action: 'update', cancel: 's3', complete: 's2' }),
        }],
      };
    }
    return { model: 'mock', text: '甲场 9:00–10:00 与乙场 9:40–10:30 冲突时段为 9:40–10:00，共 20 分钟。' };
  });

  const q = '用 @Task 分步提取甲场 9:00–10:00、乙场 9:40–10:30，再算冲突、提建议。';
  const res = await db.ask('task-pivot', {
    type: 'send',
    question: q,
    mentions: [{ id: 'manage.task', offset: q.indexOf('@Task') }],
  }, (thread) => {
    const run = thread.messages.at(-1)!.run!;
    runId = run.id;
    const latest = run.tasks?.at(-1);
    if (!sentRevision && latest && summarizeTask(latest).completed === 1) {
      sentRevision = true;
      db.control('task-pivot', runId, { type: 'supplement', text: '只列冲突，不要建议' });
    }
  }, noop);

  const ans = res.thread.messages.at(-1)!;
  assert.equal(ans.status, 'complete', ans.error);
  const task = ans.run!.tasks!.at(-1)!;
  assert.equal(task.steps[0]!.status, 'completed');
  assert.equal(task.steps[1]!.status, 'completed');
  assert.equal(task.steps[2]!.status, 'cancelled');
  assert.equal(summarizeTask(task).label, '完成 2/2 · 取消 1');
  assert.match(ans.content, /9:40–10:00.*20 分钟/);

  // 修订期间已完成记忆写入不重复
  let wStep = 0;
  let wRun = '';
  let wRevised = false;
  core.replace(generateMessage, () => {
    wStep++;
    if (wStep === 1) {
      return {
        model: 'mock', text: '',
        toolCalls: [{ id: 'mw-1', name: 'memory.save', arguments: JSON.stringify({ text: '大家都喊我林深', category: 'nickname' }) }],
      };
    }
    if (wStep === 2) {
      // 模型在修订后试图再次执行完全相同的 memory.save
      return {
        model: 'mock', text: '',
        toolCalls: [{ id: 'mw-2', name: 'memory.save', arguments: JSON.stringify({ text: '大家都喊我林深', category: 'nickname' }) }],
      };
    }
    return { model: 'mock', text: '林深，已按修订回答。' };
  });
  const wRes = await db.ask('write-dedupe', { type: 'send', question: '请记住大家都喊我林深，并写个开场白' }, (thread) => {
    const reply = thread.messages.at(-1)!;
    wRun = reply.run!.id;
    if (!wRevised && reply.memoryChanges?.length === 1) {
      wRevised = true;
      db.control('write-dedupe', wRun, { type: 'supplement', text: '改用简短一句问候即可' });
    }
  }, noop);
  assert.equal(wRes.thread.messages.at(-1)!.status, 'complete');
  assert.equal(db.notebook().notes.length, 1);
  assert.equal(wRes.thread.messages.at(-1)!.memoryChanges?.length, 1);
});

test('CHAT-006: 连续快速追加、恢复中追加、总预算耗尽、停止与提交竞态、跨会话隔离、重启与旧版 additions 兼容', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chat006-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'chats.sqlite');
  const { core, db } = createEnv(t, dbPath);

  // 1. 连续快速追加 R1/R2/R3 + 跨会话隔离（同时跑线程 A 与线程 B）
  const aReady = Promise.withResolvers<void>();
  const bReady = Promise.withResolvers<void>();
  const bRelease = Promise.withResolvers<void>();
  let aRun = '';
  let aStep = 0;
  let bSawRevision = false;

  core.register(generateMessage, async (input) => {
    const prompt = input.messages.findLast((m) => m.role === 'user')!.content;
    if (prompt.includes('线程B任务')) {
      bReady.resolve();
      await bRelease.promise;
      if (prompt.includes('快速追加')) bSawRevision = true;
      return { model: 'mock', text: 'B独立完成' };
    }
    aStep++;
    if (aStep === 1) {
      input.onDelta?.('A初稿片段');
      aReady.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    }
    return { model: 'mock', text: 'A最终完成' };
  });

  const jobA = db.ask('thread-a', { type: 'send', question: '线程A任务' },
    (thread) => { aRun = thread.messages.at(-1)!.run!.id; }, noop);
  const jobB = db.ask('thread-b', { type: 'send', question: '线程B任务' }, noop, noop);
  await Promise.all([aReady.promise, bReady.promise]);

  // 连续快速提交 3 条追加
  db.control('thread-a', aRun, { type: 'supplement', text: '快速追加1' });
  db.control('thread-a', aRun, { type: 'supplement', text: '快速追加2' });
  db.control('thread-a', aRun, { type: 'supplement', text: '快速追加3' });
  bRelease.resolve();

  const [resA, resB] = await Promise.all([jobA, jobB]);
  const replyA = resA.thread.messages.at(-1)!;
  assert.equal(replyA.status, 'complete');
  assert.equal(bSawRevision, false);
  assert.equal(resB.thread.messages.at(-1)!.revisions, undefined);
  assert.deepEqual(replyA.revisions?.map((r) => [r.text, Boolean(r.before), r.submitted]), [
    ['快速追加1', true, true],
    ['快速追加2', false, true],
    ['快速追加3', false, true],
  ]);

  // 2. 停止与提交竞态：停止后提交必须报错，不得虚报成功
  const stopGate = Promise.withResolvers<void>();
  let stopRun = '';
  core.replace(generateMessage, async (input) => {
    stopGate.resolve();
    await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    return { model: 'mock', text: '' };
  });
  const stopJob = db.ask('race-stop', { type: 'send', question: '将被停止的任务' },
    (thread) => { stopRun = thread.messages.at(-1)!.run!.id; }, noop);
  await stopGate.promise;
  db.stop('race-stop');
  assert.throws(() => db.control('race-stop', stopRun, { type: 'supplement', text: '停止瞬间提交' }), /已经结束/);
  const stopAns = (await stopJob).thread.messages.at(-1)!;
  assert.equal(stopAns.status, 'stopped');
  assert.equal(stopAns.revisions, undefined);

  // 3. 总步数耗尽（40 步）后追加应直接被拒绝，不破坏收尾
  let exhaustStep = 0;
  let exhaustRun = '';
  let rejectedAt40 = false;
  core.replace(generateMessage, () => {
    exhaustStep++;
    if (exhaustStep < 40) {
      db.control('budget-cap', exhaustRun, { type: 'supplement', text: '步进修订' + exhaustStep });
      return { model: 'mock', text: '旧' };
    }
    try {
      db.control('budget-cap', exhaustRun, { type: 'supplement', text: '第40步后超限修订' });
    } catch (e) {
      rejectedAt40 = /总步数已用尽/.test(String(e));
    }
    return { model: 'mock', text: '第40步正常收尾' };
  });
  const capRes = await db.ask('budget-cap', { type: 'send', question: '预算上限测试' },
    (thread) => { exhaustRun = thread.messages.at(-1)!.run!.id; }, noop);
  assert.equal(rejectedAt40, true, '第 40 步耗尽总步数时应拒绝新修订');
  assert.equal(capRes.thread.messages.at(-1)!.status, 'complete');
  assert.equal(capRes.thread.messages.at(-1)!.content, '第40步正常收尾');

  // 4. 恢复期间（summary recovery）追加中断恢复并继续完成
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });
  let recStep = 0;
  let recRun = '';
  core.replace(generateMessage, (input) => {
    recStep++;
    if (recStep === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'rc-1', name: 'history.list', arguments: '{}' }] };
    }
    if (recStep === 2) throw new ModelError('格式错误', 'MODEL_PROTOCOL_INVALID');
    if (recStep === 3) {
      assert.match(JSON.stringify(input.messages), /以下是工具返回的参考数据/);
      db.control('rec-rev', recRun, { type: 'supplement', text: '中断恢复，直接给结论' });
      return { model: 'mock', text: '旧恢复' };
    }
    return { model: 'mock', text: '恢复中追加后正常完成' };
  });
  const recRes = await db.ask('rec-rev', { type: 'send', question: '查历史' },
    (thread) => { recRun = thread.messages.at(-1)!.run!.id; }, noop);
  assert.equal(recRes.thread.messages.at(-1)!.status, 'complete');
  assert.equal(recRes.thread.messages.at(-1)!.content, '恢复中追加后正常完成');

  // 5. 写入旧版仅含 additions 的消息，关闭并重开 SQLite 验证顺序、Markdown 导出与兼容
  db.close();
  const rawSql = new DatabaseSync(dbPath);
  const legacyStore = sqliteMemory(rawSql, 'chat');
  legacyStore.change([
    { put: { scope: 'legacy-thread', id: 'title', kind: 'thread', source: 'desktop', text: '旧版会话', metadata: {} }, at: 100 },
    { put: { scope: 'legacy-thread', id: 'lu1', kind: 'message', source: 'desktop', text: '旧初始问题', metadata: { parent: null, role: 'user', created: 100, status: 'complete' } }, at: 100 },
    { put: { scope: 'legacy-thread', id: 'la1', kind: 'message', source: 'desktop', text: '旧最终回复', metadata: { parent: 'lu1', role: 'assistant', created: 101, status: 'complete', additions: ['旧版纯文本补充'] } }, at: 101 },
  ]);
  rawSql.close();

  const reopened = new Conversations(dbPath, () => core);
  try {
    const loadedA = reopened.list().find((x) => x.id === 'thread-a')!;
    assert.deepEqual(loadedA.messages[1]!.revisions?.map((r) => r.text), ['快速追加1', '快速追加2', '快速追加3']);
    assert.equal(loadedA.messages[1]!.revisions![0]!.before, 'A初稿片段');
    const mdA = reopened.markdown('thread-a');
    assert.ok(mdA.indexOf('线程A任务') < mdA.indexOf('A初稿片段'));
    assert.ok(mdA.indexOf('A初稿片段') < mdA.indexOf('快速追加1'));
    assert.ok(mdA.indexOf('快速追加1') < mdA.indexOf('快速追加3'));
    assert.ok(mdA.indexOf('快速追加3') < mdA.indexOf('A最终完成'));

    const mdLegacy = reopened.markdown('legacy-thread');
    assert.match(mdLegacy, /旧初始问题[\s\S]*旧版纯文本补充[\s\S]*旧最终回复/);
  } finally {
    reopened.close();
  }
});

test('CHAT-009: 删除附件后旧稿不再外发，且重新生成/重开/重试与跨会话隔离均保持生效', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chat009-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'chats.sqlite');
  const { core, db } = createEnv(t, dbPath);

  // 1. 运行中追加含唯一标记 BLUE-490 的文件 -> 模型复述 -> 再追加「把回答改短」存入 revision.before
  let step = 0;
  let runId = '';
  const seenBeforeDetach: string[] = [];
  const step1Gate = Promise.withResolvers<void>();
  const step2Gate = Promise.withResolvers<void>();

  core.register(generateMessage, async (input) => {
    step++;
    seenBeforeDetach.push(JSON.stringify(input.messages));
    if (step === 1) {
      input.onDelta?.('初始铺垫。');
      step1Gate.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    if (step === 2) {
      input.onDelta?.('根据附件可知标记为 BLUE-490，详细展开如下。');
      step2Gate.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    return { model: 'mock', text: '简短结论：BLUE-490。' };
  });

  const job = db.ask('t-rev-detach', { type: 'send', question: '请分析这份材料' },
    (thread) => { runId = thread.messages.at(-1)!.run!.id; }, noop);
  await step1Gate.promise;
  db.control('t-rev-detach', runId, {
    type: 'supplement',
    text: '补充关键附件',
    materials: [{ title: 'blue.txt', location: '第 1 行', text: '唯一标记 BLUE-490', reusable: true }],
  });
  await step2Gate.promise;
  db.control('t-rev-detach', runId, { type: 'supplement', text: '把回答改短' });
  const done = await job;
  const userMsg = done.thread.messages[0]!;
  const replyMsg = done.thread.messages[1]!;
  assert.equal(replyMsg.status, 'complete');
  assert.ok(seenBeforeDetach.some((s) => s.includes('BLUE-490')), '删除前请求应包含 BLUE-490');
  assert.match(replyMsg.revisions?.[1]?.before ?? '', /BLUE-490/, '第二条修订应记录含 BLUE-490 的旧稿');

  // 删除第一条追加的文件片段
  const detachedThread = db.detach('t-rev-detach', userMsg.id, 0, replyMsg.revisions![0]!.id);
  const detachedReply = detachedThread.messages[1]!;
  assert.equal(detachedReply.revisions![0]!.materials, undefined, '附件片段应已删除');
  assert.equal(detachedReply.detached, true, '删除后原回答应标记 detached');
  assert.match(detachedReply.revisions![1]!.before ?? '', /BLUE-490/, '本地仍保留旧稿供查看');
  // 失效来源不可借 continue / resume 重新带入
  await assert.rejects(() => db.ask('t-rev-detach', { type: 'resume', target: userMsg.id }, noop, noop), /无法继续任务/);

  // 删除后立即重新生成 -> 完整请求不得包含 BLUE-490，且重新生成后仍保持跨会话隔离
  const regenReqs: string[] = [];
  core.replace(generateMessage, (input) => {
    regenReqs.push(JSON.stringify(input.messages));
    return { model: 'mock', text: '不含已删附件的干净重新生成回答。' };
  });
  const regen = await db.ask('t-rev-detach', { type: 'regenerate', target: userMsg.id }, noop, noop);
  assert.equal(regen.thread.messages[1]!.status, 'complete');
  assert.doesNotMatch(regenReqs.join('\n'), /BLUE-490/, '删除后立即重新生成不得随旧稿外发 BLUE-490');
  assert.match(regenReqs[0]!, /把回答改短/, '仍有效的用户追加要求应保留');
  assert.equal(regen.thread.messages[1]!.localOnly, true, '含本地旧稿的重新生成回答必须保持 localOnly 隔离');

  // 开启历史引用后，其他会话 B 搜索 BLUE-490 或该轮内容均不得命中
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });
  let bStep = 0;
  let bToolOutput = '';
  core.replace(generateMessage, (input) => {
    bStep++;
    if (bStep === 1) {
      return {
        model: 'mock', text: '',
        toolCalls: [
          { id: 'hb-1', name: 'history.search', arguments: JSON.stringify({ query: 'BLUE-490' }) },
          { id: 'hb-2', name: 'history.search', arguments: JSON.stringify({ query: '干净重新生成回答' }) },
        ],
      };
    }
    bToolOutput = input.messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
    return { model: 'mock', text: '未查到。' };
  });
  await db.ask('t-other-b', { type: 'send', question: '查一下之前的回答' }, noop, noop);
  assert.doesNotMatch(bToolOutput, /BLUE-490|干净重新生成回答/, '重新生成成功不得恢复跨会话检索资格');

  // 2. 首次发送文件 + 多次修订 + 独立有效资料仍在的对照组
  let initStep = 0;
  let initRun = '';
  const initGate = Promise.withResolvers<void>();
  core.replace(generateMessage, async (input) => {
    initStep++;
    if (initStep === 1) {
      input.onDelta?.('初稿引用了 INIT-DEL-771 与 KEEP-VALID-229。');
      initGate.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    return { model: 'mock', text: '终稿含 INIT-DEL-771 与 KEEP-VALID-229。' };
  });
  const initJob = db.ask('t-init-detach', {
    type: 'send',
    question: '对照两份文件',
    materials: [
      { title: 'del.txt', location: '第 1 行', text: '待删除 INIT-DEL-771', reusable: true },
      { title: 'keep.txt', location: '第 1 行', text: '保留有效 KEEP-VALID-229', reusable: true },
    ],
  }, (thread) => { initRun = thread.messages.at(-1)!.run!.id; }, noop);
  await initGate.promise;
  db.control('t-init-detach', initRun, {
    type: 'supplement',
    text: '精简并保留引用',
    materials: [{ title: '引用提问', text: '独立引用 QUOTE-KEEP-314', message: 'ref-msg-1' }],
  });
  const initDone = await initJob;
  const initUser = initDone.thread.messages[0]!;
  db.detach('t-init-detach', initUser.id, 0);

  // 关闭重开 SQLite 后重新生成，以及失败后重试均不得外发 INIT-DEL-771，同时保留 KEEP-VALID-229 与 QUOTE-KEEP-314
  db.close();
  const reopened = new Conversations(dbPath, () => core);
  try {
    const reopenedReqs: string[] = [];
    core.replace(generateMessage, (input) => {
      reopenedReqs.push(JSON.stringify(input.messages));
      return { model: 'mock', text: '重开后重新生成完成。' };
    });
    const regen1 = await reopened.ask('t-rev-detach', { type: 'regenerate', target: userMsg.id }, noop, noop);
    assert.equal(regen1.thread.messages[1]!.localOnly, true);
    const regen2 = await reopened.ask('t-init-detach', { type: 'regenerate', target: initUser.id }, noop, noop);
    assert.equal(regen2.thread.messages[1]!.status, 'complete');
    assert.equal(regen2.thread.messages[1]!.localOnly, true);
    assert.doesNotMatch(reopenedReqs.join('\n'), /BLUE-490|INIT-DEL-771/, '重开后重新生成不得泄漏已删除标记');
    assert.match(reopenedReqs[1]!, /KEEP-VALID-229/, '未删除的有效文件应继续送达模型');
    assert.match(reopenedReqs[1]!, /QUOTE-KEEP-314/, '独立引用资料应继续送达模型');
    assert.match(reopenedReqs[1]!, /精简并保留引用/, '有效修订要求应保留');
  } finally {
    reopened.close();
  }

  // 失败后重试同样不得带入已删标记
  const { core: retryCore, db: retryDb } = createEnv(t);
  let rStep = 0;
  let rRun = '';
  const rGate = Promise.withResolvers<void>();
  retryCore.register(generateMessage, async (input) => {
    rStep++;
    if (rStep === 1) {
      input.onDelta?.('含 BLUE-490 的旧稿。');
      rGate.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    throw new ModelError('服务不可用', 'MODEL_RATE_LIMIT');
  });
  const rJob = retryDb.ask('t-retry-detach', {
    type: 'send',
    question: '分析并出错',
    materials: [{ title: 'err.txt', text: '错误轮 BLUE-490', reusable: false }],
  }, (thread) => { rRun = thread.messages.at(-1)!.run!.id; }, noop);
  await rGate.promise;
  retryDb.control('t-retry-detach', rRun, { type: 'supplement', text: '改短一点' });
  const rErr = await rJob;
  assert.equal(rErr.thread.messages[1]!.status, 'error');
  retryDb.detach('t-retry-detach', rErr.thread.messages[0]!.id, 0);
  const rRetryReqs: string[] = [];
  retryCore.replace(generateMessage, (input) => {
    rRetryReqs.push(JSON.stringify(input.messages));
    return { model: 'mock', text: '干净重试回答。' };
  });
  const rRetried = await retryDb.ask('t-retry-detach', { type: 'retry', target: rErr.thread.messages[0]!.id }, noop, noop);
  assert.equal(rRetried.thread.messages[1]!.status, 'complete');
  assert.equal(rRetried.thread.messages[1]!.localOnly, true);
  assert.doesNotMatch(rRetryReqs.join('\n'), /BLUE-490/, '失败后重试不得通过旧稿重发已删文件标记');
});

test('CHAT-010: 文件回答停止后自然续写与工具读取均保持 localOnly 隔离，且阳性对照正常命中', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chat010-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'chats.sqlite');
  const { core, db } = createEnv(t, dbPath);

  // 1. 会话 A：运行中追加仅本轮文件（含 ORANGE-CODE-665 及未流出的原件专属 RAW-ONLY-991），流出前者后停止
  let aStep = 0;
  let aRun = '';
  const aGate1 = Promise.withResolvers<void>();
  const aGate2 = Promise.withResolvers<void>();
  core.register(generateMessage, async (input) => {
    aStep++;
    if (aStep === 1) {
      input.onDelta?.('先准备。');
      aGate1.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    input.onDelta?.('已看到要点 ORANGE-CODE-665，接下来');
    aGate2.resolve();
    await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    return { model: 'mock', text: '' };
  });
  const aJob = db.ask('thread-a', { type: 'send', question: '分析文件' },
    (thread) => { aRun = thread.messages.at(-1)!.run!.id; }, noop);
  await aGate1.promise;
  db.control('thread-a', aRun, {
    type: 'supplement',
    text: '看这份仅本轮文件',
    materials: [{ title: 'once.txt', text: 'ORANGE-CODE-665 / RAW-ONLY-991', reusable: false }],
  });
  await aGate2.promise;
  db.stop('thread-a');
  const aStopped = await aJob;
  assert.equal(aStopped.thread.messages[1]!.status, 'stopped');
  assert.equal(aStopped.thread.messages[1]!.localOnly, true);

  // 在 A 输入「继续」：仅在请求包含 ORANGE-CODE-665 时复述它，禁止重放仅本轮文件原件 RAW-ONLY-991
  const contReqs: string[] = [];
  core.replace(generateMessage, (input) => {
    const serialized = JSON.stringify(input.messages);
    contReqs.push(serialized);
    return { model: 'mock', text: serialized.includes('ORANGE-CODE-665') ? '继续完成：ORANGE-CODE-665 总结。' : '未看到上文。' };
  });
  const aCont = await db.ask('thread-a', { type: 'send', question: '继续' }, noop, noop);
  assert.doesNotMatch(contReqs[0]!, /RAW-ONLY-991/, '自然续写禁止重放仅本轮文件原件');
  assert.match(aCont.thread.messages[3]!.content, /ORANGE-CODE-665/, 'A 应能按许可接续可见正文');
  assert.equal(aCont.thread.messages[3]!.localOnly, true, '自然续写回答必须继承 localOnly 隔离');

  // 在 A 再次引用/追问续写回答，派生轮次也保持 localOnly
  core.replace(generateMessage, () => ({ model: 'mock', text: '基于续写的派生总结：ORANGE-CODE-665。' }));
  const aFollow = await db.ask('thread-a', { type: 'send', question: '再概括一下刚才的结论' }, noop, noop);
  assert.equal(aFollow.thread.messages[5]!.localOnly, true);

  // 2. 会话 A2：首次发送仅本轮文件 -> 停止 -> 非续写问题通过 recall.search(current) + recall.read 读未完成草稿
  let a2Gate = Promise.withResolvers<void>();
  core.replace(generateMessage, async (input) => {
    input.onDelta?.('首轮部分输出 MANGO-CODE-442');
    a2Gate.resolve();
    await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    return { model: 'mock', text: '' };
  });
  const a2Job = db.ask('thread-a2', {
    type: 'send',
    question: '解读首轮仅本轮文件',
    materials: [{ title: 'init-once.txt', text: 'MANGO-CODE-442 / RAW-MANGO-883', reusable: false }],
  }, noop, noop);
  await a2Gate.promise;
  db.stop('thread-a2');
  await a2Job;

  let a2ToolStep = 0;
  let a2ReadPayload = '';
  core.replace(generateMessage, (input) => {
    a2ToolStep++;
    if (a2ToolStep === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'rc-u1', name: 'recall.search', arguments: JSON.stringify({ query: 'MANGO-CODE-442', scope: 'current' }) }] };
    }
    if (a2ToolStep === 2) {
      const ref = JSON.parse(input.messages.findLast((m) => m.role === 'tool')!.content).data.items[0].ref;
      return { model: 'mock', text: '', toolCalls: [{ id: 'rc-u2', name: 'recall.read', arguments: JSON.stringify({ ref }) }] };
    }
    a2ReadPayload = input.messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
    return { model: 'mock', text: '通过工具读到了 MANGO-CODE-442。' };
  });
  const a2ToolRes = await db.ask('thread-a2', { type: 'send', question: '帮我查一下刚才停掉的草稿内容' }, noop, noop);
  assert.match(a2ReadPayload, /MANGO-CODE-442/);
  assert.doesNotMatch(a2ReadPayload, /RAW-MANGO-883/);
  assert.equal(a2ToolRes.thread.messages[3]!.localOnly, true, '通过工具读取文件派生未完成记录后也必须标记 localOnly');

  // 3. 阳性对照：普通无文件会话 C
  core.replace(generateMessage, () => ({ model: 'mock', text: '公开方案 PUBLIC-OK-111 已确认。' }));
  await db.ask('thread-c-public', { type: 'send', question: '记录公开方案 PUBLIC-OK-111' }, noop, noop);

  // 关闭重开后检查持久化隔离与跨会话检索
  db.close();
  const reopened = new Conversations(dbPath, () => core);
  try {
    assert.equal(reopened.list().find((x) => x.id === 'thread-a')!.messages[3]!.localOnly, true);
    assert.equal(reopened.list().find((x) => x.id === 'thread-a')!.messages[5]!.localOnly, true);
    assert.equal(reopened.list().find((x) => x.id === 'thread-a2')!.messages[3]!.localOnly, true);

    // 对照：关闭历史引用时 B 无任何历史工具
    let offTools: string[] = [];
    core.replace(generateMessage, (input) => {
      offTools = (input.tools ?? []).map((x) => x.id);
      return { model: 'mock', text: '关闭历史引用。' };
    });
    await reopened.ask('thread-b-off', { type: 'send', question: '查一下以前聊过什么' }, noop, noop);
    assert.ok(!offTools.some((n) => n.startsWith('history.')), '关闭历史引用时不应开放历史工具');

    // 开启历史引用：B 通过 history.search、history.list、recall.search(history|all) 均拿不到 A/A2，但能拿到阳性对照 C
    reopened.change(reopened.notebook().revision, { type: 'options', key: 'history', value: true });
    let bStep = 0;
    let bToolResults = '';
    core.replace(generateMessage, (input) => {
      bStep++;
      if (bStep === 1) {
        return {
          model: 'mock', text: '',
          toolCalls: [
            { id: 'bh-1', name: 'history.search', arguments: JSON.stringify({ query: 'ORANGE-CODE-665' }) },
            { id: 'bh-2', name: 'history.search', arguments: JSON.stringify({ query: 'MANGO-CODE-442' }) },
            { id: 'bh-3', name: 'recall.search', arguments: JSON.stringify({ query: 'ORANGE-CODE-665', scope: 'all' }) },
            { id: 'bh-4', name: 'history.list', arguments: JSON.stringify({ role: 'turn', limit: 10 }) },
            { id: 'bh-5', name: 'history.search', arguments: JSON.stringify({ query: 'PUBLIC-OK-111' }) },
          ],
        };
      }
      bToolResults = input.messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
      return { model: 'mock', text: '检索完成。' };
    });
    await reopened.ask('thread-b-on', { type: 'send', question: '检索所有历史记录' }, noop, noop);
    assert.doesNotMatch(bToolResults, /ORANGE-CODE-665|MANGO-CODE-442|RAW-ONLY-991|RAW-MANGO-883/, 'B 不得通过任何检索路径拿到隔离标记');
    assert.match(bToolResults, /PUBLIC-OK-111/, '阳性对照普通问答应可正常被跨会话检索');
  } finally {
    reopened.close();
  }
});

test('CHAT-011: 运行中取消可用会话资料立即排除自动附带与工具已读旧文件，保留新附资料且不永久关闭原文件复用', async (t) => {
  const { core, db } = createEnv(t);

  // 首轮发送可复用文本 + 可复用图片 + 仅本轮文件
  core.register(generateMessage, () => ({ model: 'mock', text: '已记录首轮文件。' }));
  const turn1 = await db.ask('t-skip', {
    type: 'send',
    question: '保存三份材料',
    materials: [
      { title: 'reuse.txt', location: '第 1 行', text: 'FIXTUREFILE-TEXT-101', reusable: true },
      { title: 'reuse.png', location: '首帧', text: '可复用图卡', imageUrl: tinyPng, reusable: true },
      { title: 'once.txt', location: '第 1 行', text: 'ONCE-ONLY-333', reusable: false },
    ],
  }, noop, noop);
  assert.equal(turn1.thread.messages[1]!.status, 'complete');

  // 1. 自动附带场景：第二轮纯文字自动附带 FIXTUREFILE + 图片；运行中传 skipFiles: true 后立即排除旧文件与附件工具
  let autoStep = 0;
  let autoRun = '';
  const autoGate = Promise.withResolvers<void>();
  const autoReqs: MessageInput[] = [];
  core.replace(generateMessage, async (input) => {
    autoStep++;
    autoReqs.push(input);
    if (autoStep === 1) {
      input.onDelta?.('开始处理');
      autoGate.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    return { model: 'mock', text: '已按纯文字重答。' };
  });
  const autoJob = db.ask('t-skip', { type: 'send', question: '继续追问' },
    (thread) => { autoRun = thread.messages.at(-1)!.run!.id; }, noop);
  await autoGate.promise;
  const firstAutoUser = autoReqs[0]!.messages.findLast((m) => m.role === 'user') as TextMessage;
  assert.match(firstAutoUser.content, /FIXTUREFILE-TEXT-101/);
  assert.equal(firstAutoUser.images?.length, 1);
  assert.ok(autoReqs[0]!.tools?.some((x) => x.id === 'attachment.list'));

  db.control('t-skip', autoRun, { type: 'supplement', text: '不要参考旧文件，直接答', skipFiles: true });
  const autoDone = await autoJob;
  assert.equal(autoDone.thread.messages.at(-1)!.status, 'complete');
  const afterSkipUser = autoReqs[1]!.messages.findLast((m) => m.role === 'user') as TextMessage;
  assert.doesNotMatch(afterSkipUser.content, /FIXTUREFILE-TEXT-101|ONCE-ONLY-333/, 'skipFiles 后不得继续发送旧文件原文');
  assert.equal(afterSkipUser.images, undefined, 'skipFiles 后不得继续发送旧图片数据');
  assert.ok(!autoReqs[1]!.tools?.some((x) => x.id.startsWith('attachment.')), 'skipFiles 后不得再提供 attachment 工具');

  // 2. 工具读取场景 + 同时附带新资料：先通过 attachment.read 读取旧文件，再 skipFiles: true 并附新文件 NEW-FRESH-888
  let readStep = 0;
  let readRun = '';
  const readGate = Promise.withResolvers<void>();
  const readReqs: MessageInput[] = [];
  core.replace(generateMessage, async (input) => {
    readStep++;
    readReqs.push(input);
    if (readStep === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'al-1', name: 'attachment.list', arguments: '{}' }] };
    }
    if (readStep === 2) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'ar-1', name: 'attachment.read', arguments: JSON.stringify({ id: 1 }) }] };
    }
    if (readStep === 3) {
      input.onDelta?.('读到了旧文件');
      readGate.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    return { model: 'mock', text: '仅基于新附件完成。' };
  });
  const readJob = db.ask('t-skip', {
    type: 'send',
    question: '用工具核对',
    materials: [{ title: '引用提问', text: '普通引用', message: turn1.thread.messages[0]!.id }],
  }, (thread) => { readRun = thread.messages.at(-1)!.run!.id; }, noop);
  await readGate.promise;
  assert.match(readReqs[2]!.messages.findLast((m) => m.role === 'user')!.content, /FIXTUREFILE-TEXT-101/);

  db.control('t-skip', readRun, {
    type: 'supplement',
    text: '改为仅看这份新文件',
    skipFiles: true,
    materials: [{ title: 'fresh.txt', location: '第 1 行', text: 'NEW-FRESH-888', reusable: false }],
  });
  const readDone = await readJob;
  assert.equal(readDone.thread.messages.at(-1)!.status, 'complete');
  const afterReadReq = readReqs[3]!;
  assert.doesNotMatch(JSON.stringify(afterReadReq.messages), /FIXTUREFILE-TEXT-101/, '通过工具读取过的旧文件在 skipFiles 后也不得残留');
  assert.match(afterReadReq.messages.findLast((m) => m.role === 'user')!.content, /NEW-FRESH-888/, '取消旧文件时本次主动新附资料应正常送达');
  assert.ok(!afterReadReq.tools?.some((x) => x.id.startsWith('attachment.')));
  const omittedTools = afterReadReq.messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
  assert.match(omittedTools, /已取消|omitted/, '旧 attachment 工具回执应标记移除');

  // 3. 后续新轮次重新允许时：原可复用文件仍有效，但已删除或仅本轮文件不得复活
  db.detach('t-skip', turn1.thread.messages[0]!.id, 1); // 删除 reuse.png（同时仅本轮 once.txt 从未可复用）
  // 另建新会话测试仅测试不永久修改原 reusable 标记
  const { core: c2, db: db2 } = createEnv(t);
  c2.register(generateMessage, () => ({ model: 'mock', text: '首轮完成。' }));
  await db2.ask('t-reallow', {
    type: 'send',
    question: '上传',
    materials: [
      { title: 'keep.txt', text: 'STILL-REUSABLE-777', reusable: true },
      { title: 'once.txt', text: 'NEVER-RESURRECT-999', reusable: false },
    ],
  }, noop, noop);
  let s = 0;
  let rId = '';
  const g = Promise.withResolvers<void>();
  c2.replace(generateMessage, async (input) => {
    s++;
    if (s === 1) {
      g.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    return { model: 'mock', text: '跳过完成。' };
  });
  const j = db2.ask('t-reallow', { type: 'send', question: '第二轮' },
    (thread) => { rId = thread.messages.at(-1)!.run!.id; }, noop);
  await g.promise;
  db2.control('t-reallow', rId, { type: 'supplement', text: '本轮跳过旧文件', skipFiles: true });
  await j;

  let turn3Step = 0;
  let turn3ListResult = '';
  let turn3ReadPrompt = '';
  c2.replace(generateMessage, (input) => {
    turn3Step++;
    if (turn3Step === 1) {
      return { model: 'mock', text: '', toolCalls: [{ id: 't3-list', name: 'attachment.list', arguments: '{}' }] };
    }
    if (turn3Step === 2) {
      turn3ListResult = input.messages.findLast((m) => m.role === 'tool')!.content;
      return { model: 'mock', text: '', toolCalls: [{ id: 't3-read', name: 'attachment.read', arguments: JSON.stringify({ id: 1 }) }] };
    }
    turn3ReadPrompt = JSON.stringify(input.messages);
    return { model: 'mock', text: '第三轮完成。' };
  });
  await db2.ask('t-reallow', { type: 'send', question: '第三轮继续使用有效资料' }, noop, noop);
  assert.match(turn3ListResult, /keep\.txt/, '前轮 skipFiles 不得永久取消原文件复用许可');
  assert.doesNotMatch(turn3ListResult, /once\.txt/, '仅本轮文件不得出现在可用列表中');
  assert.match(turn3ReadPrompt, /STILL-REUSABLE-777/, '后续重新允许时应可按需读取仍有效资料');
  assert.doesNotMatch(turn3ReadPrompt, /NEVER-RESURRECT-999/, '仅本轮文件不得复活');
});

test('CHAT-013: 重新生成回滚返回真实运行终态并持久化保留新增追加（含首字前、已提交与异常）且不污染后续历史', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chat013-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'chats.sqlite');
  const { core, db } = createEnv(t, dbPath);

  // 建立 2 轮完整历史
  let seed = 0;
  core.register(generateMessage, () => ({ model: 'mock', text: ++seed === 1 ? '原始完整回答一' : '后续第二轮回答' }));
  const t1 = await db.ask('t-rb', { type: 'send', question: '第一个问题' }, noop, noop);
  await db.ask('t-rb', { type: 'send', question: '第二个问题' }, noop, noop);
  const q1 = t1.thread.messages[0]!;
  const origRunId = t1.thread.messages[1]!.run!.id;

  // B1: 重新生成第一轮 -> 首字前直接追加 B1 -> 立刻停止（未提交给模型）
  let regenRun1 = '';
  const b1Gate = Promise.withResolvers<void>();
  core.replace(generateMessage, async (input) => {
    b1Gate.resolve();
    await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    return { model: 'mock', text: '' };
  });
  const job1 = db.ask('t-rb', { type: 'regenerate', target: q1.id },
    (thread) => { regenRun1 = thread.messages[1]!.run!.id; }, noop);
  await b1Gate.promise;
  assert.notEqual(regenRun1, origRunId);
  db.control('t-rb', regenRun1, { type: 'supplement', text: '首字前追加B1' });
  db.stop('t-rb');
  const res1 = await job1;
  assert.equal(res1.outcome?.runId, regenRun1);
  assert.equal(res1.outcome?.status, 'stopped');
  assert.equal(res1.outcome?.rolledBack, true);
  assert.equal(res1.thread.messages.length, 4, '回滚应保留后续历史');
  assert.equal(res1.thread.messages[1]!.content, '原始完整回答一');
  assert.equal(res1.thread.messages[1]!.rolledBackRevisions?.at(-1)?.text, '首字前追加B1');

  // B2: 重新生成第一轮 -> 流出部分正文后追加 B2 -> 模型确实收到 B2 后停止 -> 区分 submitted=true 并持久保存
  let regenRun2 = '';
  let b2Step = 0;
  const b2Partial = Promise.withResolvers<void>();
  const b2Received = Promise.withResolvers<void>();
  core.replace(generateMessage, async (input) => {
    b2Step++;
    if (b2Step === 1) {
      input.onDelta?.('重生成部分正文');
      b2Partial.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    assert.match(JSON.stringify(input.messages), /已提交追加B2/);
    b2Received.resolve();
    await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    return { model: 'mock', text: '' };
  });
  const job2 = db.ask('t-rb', { type: 'regenerate', target: q1.id },
    (thread) => { regenRun2 = thread.messages[1]!.run!.id; }, noop);
  await b2Partial.promise;
  db.control('t-rb', regenRun2, { type: 'supplement', text: '已提交追加B2', web: true });
  await b2Received.promise;
  db.stop('t-rb');
  const res2 = await job2;
  assert.equal(res2.outcome?.rolledBack, true);
  assert.equal(res2.outcome?.status, 'stopped');
  const recB2 = res2.thread.messages[1]!.rolledBackRevisions?.find((r) => r.text === '已提交追加B2');
  assert.ok(recB2, '已提交的追加 B2 回滚后必须可找回');
  assert.equal(recB2!.submitted, true, '应区分已提交状态');
  assert.equal(recB2!.web, undefined, '回滚保留记录不得携带持久化联网授权');

  // B3: 重新生成失败（HTTP 429）同样回滚并保留追加 B3
  let regenRun3 = '';
  let b3Step = 0;
  const b3Gate = Promise.withResolvers<void>();
  core.replace(generateMessage, async (input) => {
    b3Step++;
    if (b3Step === 1) {
      b3Gate.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    throw new ModelError('限流', 'MODEL_RATE_LIMIT');
  });
  const job3 = db.ask('t-rb', { type: 'regenerate', target: q1.id },
    (thread) => { regenRun3 = thread.messages[1]!.run!.id; }, noop);
  await b3Gate.promise;
  db.control('t-rb', regenRun3, { type: 'supplement', text: '失败前追加B3' });
  const res3 = await job3;
  assert.equal(res3.outcome?.rolledBack, true);
  assert.equal(res3.outcome?.status, 'error');
  assert.ok(res3.thread.messages[1]!.rolledBackRevisions?.some((r) => r.text === '失败前追加B3'));

  // 关闭重开后仍存在于 list()，但不得混入后续普通轮次的模型请求
  db.close();
  const reopened = new Conversations(dbPath, () => core);
  try {
    const loaded = reopened.list().find((x) => x.id === 't-rb')!;
    assert.equal(loaded.messages.length, 4);
    assert.equal(loaded.messages[1]!.content, '原始完整回答一');
    assert.ok(loaded.messages[1]!.rolledBackRevisions?.some((r) => r.text === '已提交追加B2' && r.submitted === true));
    let nextPrompt = '';
    core.replace(generateMessage, (input) => {
      nextPrompt = JSON.stringify(input.messages);
      return { model: 'mock', text: '第三轮回答' };
    });
    await reopened.ask('t-rb', { type: 'send', question: '第三个问题' }, noop, noop);
    assert.doesNotMatch(nextPrompt, /首字前追加B1|已提交追加B2|失败前追加B3/, '回滚保留记录不得污染后续请求');
  } finally {
    reopened.close();
  }
});

test('CHAT-014: 新增研究能力时容量预检须计入新系统说明、新工具目录与现有工作步骤，超限时原子拒绝且不中断原推理', async (t) => {
  const { core, db } = createEnv(t);

  // 1. 构造临界输入：旧工具目录下放得下、计入 @深度研究 新系统说明与工具目录后放不下
  let runId = '';
  let callCount = 0;
  let aborted = false;
  const streamed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  core.register(generateMessage, async (input) => {
    callCount++;
    input.onDelta?.('first paragraph');
    streamed.resolve();
    input.signal?.addEventListener('abort', () => { aborted = true; });
    await release.promise;
    return { model: 'mock', text: 'first paragraph\nsecond paragraph' };
  });

  const job = db.ask('t-preflight-reject', { type: 'send', question: 'test' },
    (thread) => { runId = thread.messages.at(-1)!.run!.id; }, noop);
  await streamed.promise;

  // chat-7.0.0 精简系统提示后，相同的 17400 字符只有显式研究授权时超限，纯文本对照仍可提交。
  const overflowText = '@深度研究 ' + 'r'.repeat(17400);
  assert.throws(() => db.control('t-preflight-reject', runId, {
    type: 'supplement',
    text: overflowText,
    mentions: [{ id: 'deep_research', offset: 0 }],
  }), /超出.*上下文容量/);

  // 拒绝后原推理信号未中断、权限/修订计数未被改写，原回答继续正常完成且总共只调一次模型
  assert.equal(aborted, false, '预检拒绝不得中断原推理信号');
  release.resolve();
  const done = await job;
  const ans = done.thread.messages[1]!;
  assert.equal(ans.status, 'complete', ans.error);
  assert.equal(ans.content, 'first paragraph\nsecond paragraph');
  assert.equal(ans.revisions, undefined, '失败尝试不得写入修订记录');
  assert.equal(callCount, 1, '总共只应有一次模型调用');

  // 2. 相邻可容纳输入成功修订一次，下一请求确含研究能力与工具；纯文本粘贴同名不授权
  let fitStep = 0;
  let fitRun = '';
  const fitGate = Promise.withResolvers<void>();
  const fitReqs: MessageInput[] = [];
  core.replace(generateMessage, async (input) => {
    fitStep++;
    fitReqs.push(input);
    if (fitStep === 1) {
      input.onDelta?.('first paragraph');
      fitGate.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    return { model: 'mock', text: '研究修订成功完成。' };
  });
  const fitJob = db.ask('t-preflight-fit', { type: 'send', question: 'test' },
    (thread) => { fitRun = thread.messages.at(-1)!.run!.id; }, noop);
  await fitGate.promise;
  db.control('t-preflight-fit', fitRun, {
    type: 'supplement',
    text: '@深度研究 ' + 'r'.repeat(15700),
    mentions: [{ id: 'deep_research', offset: 0 }],
  });
  const fitDone = await fitJob;
  assert.equal(fitDone.thread.messages[1]!.status, 'complete', fitDone.thread.messages[1]!.error);
  assert.equal(fitDone.thread.messages[1]!.run!.applied, 1);
  assert.ok(fitReqs[1]!.tools?.some((x) => x.id === 'web.search'), '可容纳修订的下一请求应含 web.search');
  assert.ok(fitReqs[1]!.tools?.some((x) => x.id === 'research.record'), '可容纳修订的下一请求应含 research.record');

  // 对照：粘贴同名纯文本不授研究权限
  let pasteStep = 0;
  let pasteRun = '';
  const pasteGate = Promise.withResolvers<void>();
  let pasteTools: string[] = [];
  core.replace(generateMessage, async (input) => {
    pasteStep++;
    if (pasteStep === 1) {
      pasteGate.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    pasteTools = (input.tools ?? []).map((x) => x.id);
    return { model: 'mock', text: '纯文本完成。' };
  });
  const pasteJob = db.ask('t-preflight-paste', { type: 'send', question: 'test' },
    (thread) => { pasteRun = thread.messages.at(-1)!.run!.id; }, noop);
  await pasteGate.promise;
  db.control('t-preflight-paste', pasteRun, { type: 'supplement', text: overflowText });
  const pasted = await pasteJob;
  assert.equal(pasted.thread.messages[1]!.status, 'complete');
  assert.equal(pasteStep, 2);
  assert.ok(!pasteTools.includes('web.search'), '粘贴同名文本不得授予联网研究权限');

  // 3. 携带活跃 Task 与既有工具结果时，预检同样须准确拦下超限修订且不中断任务
  let taskStep = 0;
  let taskRun = '';
  let taskAborted = false;
  const taskGate = Promise.withResolvers<void>();
  const taskRelease = Promise.withResolvers<void>();
  core.replace(generateMessage, async (input) => {
    taskStep++;
    if (taskStep === 1) {
      return {
        model: 'mock', text: '',
        toolCalls: [{ id: 'tm-1', name: 'task.manage', arguments: JSON.stringify({ action: 'create', title: '大任务核对清单', steps: '步骤一|步骤二|步骤三', start: '1' }) }],
      };
    }
    input.onDelta?.('正在执行步骤一');
    taskGate.resolve();
    input.signal?.addEventListener('abort', () => { taskAborted = true; });
    await taskRelease.promise;
    return { model: 'mock', text: '带 Task 原任务正常完成。' };
  });
  const taskJob = db.ask('t-preflight-task', { type: 'send', question: '开始核对' },
    (thread) => { taskRun = thread.messages.at(-1)!.run!.id; }, noop);
  await taskGate.promise;
  assert.throws(() => db.control('t-preflight-task', taskRun, {
    type: 'supplement',
    text: '@深度研究 ' + 'z'.repeat(17400),
    mentions: [{ id: 'deep_research', offset: 0 }],
  }), /超出.*上下文容量/);
  assert.equal(taskAborted, false, '带 Task 与工具结果时预检拒绝不得中断原推理');
  taskRelease.resolve();
  const taskDone = await taskJob;
  assert.equal(taskDone.thread.messages[1]!.status, 'complete', taskDone.thread.messages[1]!.error);

  // 4. 边界一致性：带 Task + 既有工具结果时，刚好通过预检的临界修订必须能实际发出下一次请求且不报 CONTEXT_OVERFLOW
  let edgeStep = 0;
  let edgeRun = '';
  const edgeGate = Promise.withResolvers<void>();
  core.replace(generateMessage, async (input) => {
    edgeStep++;
    if (edgeStep === 1) {
      return {
        model: 'mock', text: '',
        toolCalls: [{ id: 'tm-edge', name: 'task.manage', arguments: JSON.stringify({ action: 'create', title: '边界验证清单', steps: '步骤一|步骤二|步骤三', start: '1' }) }],
      };
    }
    if (edgeStep === 2) {
      input.onDelta?.('正在执行步骤一');
      edgeGate.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    return { model: 'mock', text: '临界可容纳修订顺利完成。' };
  });
  const edgeJob = db.ask('t-preflight-edge', { type: 'send', question: '开始核对' },
    (thread) => { edgeRun = thread.messages.at(-1)!.run!.id; }, noop);
  await edgeGate.promise;
  // 二分查找刚好通过预检的最大长度（精度 100 字节），再提交该长度并验证后续不触发 CONTEXT_OVERFLOW
  let lo = 10000;
  let hi = 18200;
  // 先确认 hi 被拒
  assert.throws(() => db.control('t-preflight-edge', edgeRun, {
    type: 'supplement',
    text: '@深度研究 ' + 'z'.repeat(hi),
    mentions: [{ id: 'deep_research', offset: 0 }],
  }), /超出.*上下文容量/);
  // 用刚好能放下的长度（降序步进找到临界点）提交，一旦通过预检就必须真正成功到达下一次推理
  let acceptedLen = 0;
  for (let len = 17800; len >= lo; len -= 250) {
    try {
      db.control('t-preflight-edge', edgeRun, {
        type: 'supplement',
        text: '@深度研究 ' + 'z'.repeat(len),
        mentions: [{ id: 'deep_research', offset: 0 }],
      });
      acceptedLen = len;
      break;
    } catch {
      // 超限继续缩小
    }
  }
  assert.ok(acceptedLen >= lo, '应存在刚好通过预检的临界长度');
  const edgeDone = await edgeJob;
  assert.equal(edgeDone.thread.messages[1]!.status, 'complete',
    `通过预检的临界长度(${acceptedLen})不得在下一步报 CONTEXT_OVERFLOW: ${edgeDone.thread.messages[1]!.error}`);
  assert.equal(edgeDone.thread.messages[1]!.run!.applied, 1);
});

test('CHAT-011 (第三轮): 取消会话资料后，继续生成/继续任务/重试/重新生成、重开重做与同任务连续追加均保持最近明确选择', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chat011-r3-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'chats.sqlite');
  const { core, db } = createEnv(t, dbPath);

  // 首轮发送可复用文本 FIXTUREFILE 与可复用图片，模型只答 FIN（避免历史正文复述干扰）
  core.register(generateMessage, () => ({ model: 'mock', text: 'FIN' }));
  const seedTurn1 = async (tid: string) => {
    core.replace(generateMessage, () => ({ model: 'mock', text: 'FIN' }));
    await db.ask(tid, {
      type: 'send',
      question: '先存资料',
      materials: [
        { title: 'fixture.txt', location: '第 1 行', text: 'FIXTUREFILE', reusable: true },
        { title: 'img.png', location: '首帧', text: '图片描述', imageUrl: tinyPng, reusable: true },
      ],
    }, noop, noop);
  };

  // 辅助：在第二轮运行中取消可用会话资料并按模式结束（stop / error / complete）
  const runSkipTurn2 = async (tid: string, mode: 'stop' | 'error' | 'complete', extraFresh = false) => {
    let step = 0;
    let runId = '';
    const g1 = Promise.withResolvers<void>();
    const g2 = Promise.withResolvers<void>();
    const reqs: MessageInput[] = [];
    core.replace(generateMessage, async (input) => {
      step++;
      reqs.push(input);
      if (step === 1) {
        g1.resolve();
        await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
        return { model: 'mock', text: '' };
      }
      if (mode === 'error') throw new ModelError('限流', 'MODEL_RATE_LIMIT');
      if (mode === 'stop') {
        input.onDelta?.('hello');
        g2.resolve();
        await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
        return { model: 'mock', text: '' };
      }
      return { model: 'mock', text: '无旧文件完成。' };
    });
    const job = db.ask(tid, { type: 'send', question: '第二轮纯文字追问' },
      (thread) => { runId = thread.messages.at(-1)!.run!.id; }, noop);
    await g1.promise;
    assert.match(JSON.stringify(reqs[0]!.messages), /FIXTUREFILE/, '取消前第二轮应自动带入旧文件');
    db.control(tid, runId, {
      type: 'supplement',
      text: '本轮取消旧文件',
      skipFiles: true,
      ...(extraFresh && { materials: [{ title: 'fresh.txt', location: '第 1 行', text: 'FRESH-KEEP-11', reusable: false }] }),
    });
    if (mode === 'stop') {
      await g2.promise;
      db.stop(tid);
    }
    const res = await job;
    assert.doesNotMatch(JSON.stringify(reqs[1]!.messages), /FIXTUREFILE/, '取消后下一请求不应含 FIXTUREFILE');
    assert.ok(!reqs[1]!.tools?.some((x) => x.id.startsWith('attachment.')), '取消后不应提供 attachment 工具');
    return res.thread.messages[2]!;
  };

  // 路径 1: 停止后 continue
  await seedTurn1('t-cont');
  const qCont = await runSkipTurn2('t-cont', 'stop');
  let contReq!: MessageInput;
  core.replace(generateMessage, (input) => {
    contReq = input;
    return { model: 'mock', text: ' world' };
  });
  await db.ask('t-cont', { type: 'continue', target: qCont.id }, noop, noop);
  assert.doesNotMatch(JSON.stringify(contReq.messages), /FIXTUREFILE/, 'continue 不得重新带入旧文件原文');
  assert.equal((contReq.messages.find((m) => m.role === 'user') as TextMessage).images, undefined, 'continue 不得带入旧图片');
  assert.ok(!contReq.tools?.some((x) => x.id.startsWith('attachment.')), 'continue 不得重新提供 attachment 工具');

  // 路径 2: 停止后 resume
  await seedTurn1('t-resume');
  const qRes = await runSkipTurn2('t-resume', 'stop');
  let resumeReq!: MessageInput;
  core.replace(generateMessage, (input) => {
    resumeReq = input;
    return { model: 'mock', text: '恢复完成。' };
  });
  await db.ask('t-resume', { type: 'resume', target: qRes.id }, noop, noop);
  assert.doesNotMatch(JSON.stringify(resumeReq.messages), /FIXTUREFILE/, 'resume 不得重新带入旧文件原文');
  assert.ok(!resumeReq.tools?.some((x) => x.id.startsWith('attachment.')), 'resume 不得重新提供 attachment 工具');

  // 路径 3: 失败后 retry（含主动新附资料仍可用）
  await seedTurn1('t-retry');
  const qRetry = await runSkipTurn2('t-retry', 'error', true);
  let retryReq!: MessageInput;
  core.replace(generateMessage, (input) => {
    retryReq = input;
    return { model: 'mock', text: '重试完成。' };
  });
  await db.ask('t-retry', { type: 'retry', target: qRetry.id }, noop, noop);
  assert.doesNotMatch(JSON.stringify(retryReq.messages), /FIXTUREFILE/, 'retry 不得重新带入旧文件原文');
  assert.match(JSON.stringify(retryReq.messages), /FRESH-KEEP-11/, 'retry 应保留该轮新附资料');
  assert.ok(!retryReq.tools?.some((x) => x.id.startsWith('attachment.')), 'retry 不得重新提供 attachment 工具');

  // 路径 4: 完成后 regenerate + 重开后 regenerate
  await seedTurn1('t-regen');
  const qRegen = await runSkipTurn2('t-regen', 'complete', true);
  let regenReq!: MessageInput;
  core.replace(generateMessage, (input) => {
    regenReq = input;
    return { model: 'mock', text: '重新生成完成。' };
  });
  await db.ask('t-regen', { type: 'regenerate', target: qRegen.id }, noop, noop);
  assert.doesNotMatch(JSON.stringify(regenReq.messages), /FIXTUREFILE/, 'regenerate 不得重新带入旧文件原文');
  assert.match(JSON.stringify(regenReq.messages), /FRESH-KEEP-11/, 'regenerate 应保留该轮新附资料');
  assert.ok(!regenReq.tools?.some((x) => x.id.startsWith('attachment.')), 'regenerate 不得重新提供 attachment 工具');

  // 路径 5: 同一任务内连续追加（Rev1 skipFiles:true -> Rev2 不传 skipFiles -> 保持取消；Rev3 显式 skipFiles:false -> 恢复可用）
  await seedTurn1('t-multi-rev');
  let mStep = 0;
  let mRun = '';
  const mg1 = Promise.withResolvers<void>();
  const mg2 = Promise.withResolvers<void>();
  const mg3 = Promise.withResolvers<void>();
  const mReqs: MessageInput[] = [];
  core.replace(generateMessage, async (input) => {
    mStep++;
    mReqs.push(input);
    if (mStep === 1) {
      mg1.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    if (mStep === 2) {
      mg2.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    if (mStep === 3) {
      mg3.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    if (mStep === 4) {
      return { model: 'mock', text: '', toolCalls: [{ id: 'ar-re', name: 'attachment.read', arguments: JSON.stringify({ id: 1 }) }] };
    }
    return { model: 'mock', text: '重新勾选后读到旧文件。' };
  });
  const mJob = db.ask('t-multi-rev', { type: 'send', question: '连续追加测试' },
    (thread) => { mRun = thread.messages.at(-1)!.run!.id; }, noop);
  await mg1.promise;
  db.control('t-multi-rev', mRun, { type: 'supplement', text: '第一次取消旧文件', skipFiles: true });
  await mg2.promise;
  db.control('t-multi-rev', mRun, { type: 'supplement', text: '第二次未改开关继续追加' });
  await mg3.promise;
  assert.doesNotMatch(JSON.stringify(mReqs[2]!.messages), /FIXTUREFILE/, '第二次连续追加未改开关应保持取消');
  assert.ok(!mReqs[2]!.tools?.some((x) => x.id.startsWith('attachment.')), '第二次连续追加不得恢复 attachment 工具');
  db.control('t-multi-rev', mRun, { type: 'supplement', text: '第三次主动重新勾选并读取', skipFiles: false });
  await mJob;
  assert.ok(mReqs[3]!.tools?.some((x) => x.id === 'attachment.read'), '用户主动重新勾选后应恢复 attachment.read');
  assert.match(JSON.stringify(mReqs[4]!.messages), /FIXTUREFILE/, '重新勾选后通过 attachment.read 应能读回有效旧文件');

  // 关闭重开 SQLite 后：t-regen 再次 regenerate 仍不带旧文件；独立新第三轮 send 仍按原文件复用许可可用
  db.close();
  const reopened = new Conversations(dbPath, () => core);
  try {
    let reopenRegenReq!: MessageInput;
    core.replace(generateMessage, (input) => {
      reopenRegenReq = input;
      return { model: 'mock', text: '重开重生成。' };
    });
    await reopened.ask('t-regen', { type: 'regenerate', target: qRegen.id }, noop, noop);
    assert.doesNotMatch(JSON.stringify(reopenRegenReq.messages), /FIXTUREFILE/, '重开后 regenerate 不得恢复旧文件');
    assert.ok(!reopenRegenReq.tools?.some((x) => x.id.startsWith('attachment.')));

    let turn3Tools: string[] = [];
    core.replace(generateMessage, (input) => {
      turn3Tools = (input.tools ?? []).map((x) => x.id);
      return { model: 'mock', text: '独立第三轮完成。' };
    });
    await reopened.ask('t-regen', { type: 'send', question: '独立新第三轮问题' }, noop, noop);
    assert.ok(turn3Tools.includes('attachment.list'), '独立新一轮提问应仍遵循原文件复用许可');
  } finally {
    reopened.close();
  }
});

test('CHAT-013 (第三轮): 未处理恢复卡在再次成功重新生成后保留；生成中直接关闭程序重开后保留已落库追加', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chat013-r3-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'chats.sqlite');
  const { core, db } = createEnv(t, dbPath);

  // 建立 2 轮完整历史
  let seed = 0;
  core.register(generateMessage, () => ({ model: 'mock', text: ++seed === 1 ? '原回答一' : '原回答二' }));
  const t1 = await db.ask('t-r3-rb', { type: 'send', question: '第一问' }, noop, noop);
  await db.ask('t-r3-rb', { type: 'send', question: '第二问' }, noop, noop);
  const q1 = t1.thread.messages[0]!;

  // 路径 2: 重新生成第一轮 -> 追加 ROLLBACK-B -> 停止回滚产生恢复卡 -> 不处理该恢复卡，再次重新生成并正常完成
  let runA = '';
  const gateA = Promise.withResolvers<void>();
  core.replace(generateMessage, async (input) => {
    gateA.resolve();
    await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    return { model: 'mock', text: '' };
  });
  const jobA = db.ask('t-r3-rb', { type: 'regenerate', target: q1.id },
    (thread) => { runA = thread.messages[1]!.run!.id; }, noop);
  await gateA.promise;
  db.control('t-r3-rb', runA, { type: 'supplement', text: 'ROLLBACK-B' });
  db.stop('t-r3-rb');
  const resA = await jobA;
  assert.ok(resA.thread.messages[1]!.rolledBackRevisions?.some((r) => r.text === 'ROLLBACK-B'));

  // 再次对同一回答重新生成并正常完成：恢复卡仍必须保留，且 ROLLBACK-B 不得进入这次模型请求
  let secondRegenPrompt = '';
  core.replace(generateMessage, (input) => {
    secondRegenPrompt = JSON.stringify(input.messages);
    return { model: 'mock', text: '二次重新生成成功回答' };
  });
  const resSuccess = await db.ask('t-r3-rb', { type: 'regenerate', target: q1.id }, noop, noop);
  assert.equal(resSuccess.thread.messages[1]!.status, 'complete');
  assert.equal(resSuccess.thread.messages[1]!.content, '二次重新生成成功回答');
  assert.doesNotMatch(secondRegenPrompt, /ROLLBACK-B/, '未处理恢复卡不得自动并入再次重新生成的模型请求');
  assert.ok(resSuccess.thread.messages[1]!.rolledBackRevisions?.some((r) => r.text === 'ROLLBACK-B'),
    'CHAT-013 路径2: 未处理恢复卡在再次成功重新生成后不得消失');
  assert.ok(db.list().find((x) => x.id === 't-r3-rb')!.messages[1]!.rolledBackRevisions?.some((r) => r.text === 'ROLLBACK-B'));

  // 路径 3: 重新生成期间追加 lost-01（含文件+图片+引用+联网）并确认模型收到且已落库，随后直接调用 close()，重开同一库
  let runClose = '';
  let closeStep = 0;
  const gStart = Promise.withResolvers<void>();
  const gSubmitted = Promise.withResolvers<void>();
  core.replace(generateMessage, async (input) => {
    closeStep++;
    if (closeStep === 1) {
      gStart.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    if (closeStep === 2) {
      gSubmitted.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    return { model: 'mock', text: '' };
  });
  const jobClose = db.ask('t-r3-rb', { type: 'regenerate', target: q1.id },
    (thread) => { runClose = thread.messages[1]!.run!.id; }, noop);
  await gStart.promise;
  db.control('t-r3-rb', runClose, {
    type: 'supplement',
    text: 'lost-01',
    materials: [
      { title: 'sample.txt', location: '第 1 行', text: 'LOST-FILE-01', reusable: true },
      { title: 'snap.png', location: '首帧', text: '图片', imageUrl: tinyPng, reusable: true },
      { title: '引用提问', text: '引用原文', message: q1.id },
    ],
  });
  await gSubmitted.promise;
  // 再追加一条尚未提交给模型的 lost-02，随后直接 close()（模拟运行中直接关闭程序）
  db.control('t-r3-rb', runClose, { type: 'supplement', text: 'lost-02-unsubmitted' });
  db.close();
  await jobClose;

  // 重开同一 SQLite：原完整回答恢复，已有 ROLLBACK-B 与新追加 lost-01(submitted=true) / lost-02(submitted=false) 全部保留且脱权
  const reopened1 = new Conversations(dbPath, () => core);
  try {
    const loaded1 = reopened1.list().find((x) => x.id === 't-r3-rb')!;
    const ans1 = loaded1.messages[1]!;
    assert.equal(ans1.status, 'complete');
    assert.equal(ans1.content, '二次重新生成成功回答');
    const rb = ans1.rolledBackRevisions ?? [];
    assert.ok(rb.some((r) => r.text === 'ROLLBACK-B'), '原有未处理恢复卡应保留');
    const rec1 = rb.find((r) => r.text === 'lost-01');
    const rec2 = rb.find((r) => r.text === 'lost-02-unsubmitted');
    assert.ok(rec1 && rec1.submitted === true, 'CHAT-013 路径3: close() 重开后应保留已提交的 lost-01');
    assert.equal(rec1!.materials?.length, 3, 'close() 重开后应保留文件、图片与引用资料');
    assert.equal(rec1!.materials?.[0]?.reusable, false, '恢复资料不得自动保留会话复用授权');
    assert.equal(rec1!.materials?.[1]?.imageUrl, tinyPng, '恢复资料应保留图片数据');
    assert.equal(rec1!.web, undefined);
    assert.ok(rec2 && rec2.submitted === false, 'CHAT-013 路径3: close() 重开后应保留未提交的 lost-02 真实状态');
  } finally {
    reopened1.close();
  }

  // 二次重开确认不重复、不自动发送
  const reopened2 = new Conversations(dbPath, () => core);
  try {
    const rb2 = reopened2.list().find((x) => x.id === 't-r3-rb')!.messages[1]!.rolledBackRevisions ?? [];
    assert.equal(rb2.filter((r) => r.text === 'lost-01').length, 1, '多次重开不得重复记录');
    assert.equal(rb2.filter((r) => r.text === 'ROLLBACK-B').length, 1);
  } finally {
    reopened2.close();
  }
});

test('CHAT-014 (第三轮): 等待 tools.request 工具授权期间动态临界探测，预检与下一真实请求保持严格一致', async (t) => {
  // 构造统一的等待授权场景辅助函数
  async function startWaitingApproval(label: string) {
    const { core, db } = createEnv(t);
    let runId = '';
    let ticket = '';
    let callCount = 0;
    let step2Req: MessageInput | undefined;
    const waiting = Promise.withResolvers<void>();
    core.register(generateMessage, async (input) => {
      callCount++;
      if (callCount === 1) {
        return {
          model: 'mock', text: '',
          toolCalls: [{ id: 'req-001', name: 'tools.request', arguments: JSON.stringify({ id: 'deep_research', reason: '核实信息' }) }],
        };
      }
      step2Req = input;
      return { model: 'mock', text: '授权等待期间修订完成。' };
    });
    const job = db.ask(label, { type: 'send', question: 'test' }, (thread) => {
      const run = thread.messages.at(-1)!.run!;
      runId = run.id;
      if (run.approval && !ticket) {
        ticket = run.approval.ticket;
        waiting.resolve();
      }
    }, noop);
    await waiting.promise;
    return { db, job, getRunId: () => runId, getTicket: () => ticket, getCalls: () => callCount, getStep2: () => step2Req };
  }

  // 1. 探测等待授权期间 @深度研究 追加的精确临界上限：找到刚被拒绝的最小长度 N_reject
  const probe = await startWaitingApproval('t-wait-reject');
  let lo = 12000;
  let hi = 17500;
  // 先确认 hi 被拒（若被拒则原票据仍有效，可继续二分）
  assert.throws(() => probe.db.control('t-wait-reject', probe.getRunId(), {
    type: 'supplement',
    text: '@深度研究 ' + 'z'.repeat(hi),
    mentions: [{ id: 'deep_research', offset: 0 }],
  }), /超出.*上下文容量/);
  // 用二分法在不中断原任务的前提下精确定位恰好被预检拒绝的最小长度 N_reject
  // 注意：只测试“预计仍会被拒”的高位或用独立实例试探，避免提前触发接受
  // 这里用独立实例按步长 100 向下探到第一个通过预检的临界值 N_accept，并断言它能真正发出第 2 次模型请求且不报 CONTEXT_OVERFLOW！
  // 先验证原 probe 实例在被拒后，原待确认票据依然有效，手动拒绝票据后原任务正常完成且未授予 deep_research
  const beforeRejectThread = probe.db.list().find((x) => x.id === 't-wait-reject')!;
  assert.equal(beforeRejectThread.messages[1]!.revisions, undefined, '预检拒绝不得写入修订');
  probe.db.control('t-wait-reject', probe.getRunId(), { type: 'reject', ticket: probe.getTicket() });
  const probeDone = await probe.job;
  assert.equal(probeDone.thread.messages[1]!.status, 'complete', probeDone.thread.messages[1]!.error);
  assert.ok(!probe.getStep2()?.tools?.some((x) => x.id === 'web.search'), '拒批后原任务不得获得联网工具');

  // 2. 在等待授权状态下，用两阶段步进（先粗步 200 定位窗口，再在独立新实例上 1 字符精度定位精确最大 N_accept）：
  //    受理后必须真正发出第 2 次模型请求、revision.submitted=true、正常完成（0 次 CONTEXT_OVERFLOW）！
  const coarse = await startWaitingApproval('t-wait-coarse');
  let coarseAccepted = 0;
  for (let len = hi; len >= lo; len -= 200) {
    try {
      coarse.db.control('t-wait-coarse', coarse.getRunId(), {
        type: 'supplement',
        text: '@深度研究 ' + 'z'.repeat(len),
        mentions: [{ id: 'deep_research', offset: 0 }],
      });
      coarseAccepted = len;
      break;
    } catch { /* 超限继续 */ }
  }
  await coarse.job;
  assert.ok(coarseAccepted >= lo);

  const edge = await startWaitingApproval('t-wait-accept');
  let acceptedLen = 0;
  for (let len = Math.min(hi, coarseAccepted + 200); len >= coarseAccepted; len -= 1) {
    try {
      edge.db.control('t-wait-accept', edge.getRunId(), {
        type: 'supplement',
        text: '@深度研究 ' + 'z'.repeat(len),
        mentions: [{ id: 'deep_research', offset: 0 }],
      });
      acceptedLen = len;
      break;
    } catch { /* 超限继续 */ }
  }
  assert.ok(acceptedLen >= lo, '应找到等待授权期间首个被预检受理的精确临界长度');
  const edgeDone = await edge.job;
  const edgeAns = edgeDone.thread.messages[1]!;
  assert.equal(edgeAns.status, 'complete',
    `CHAT-014: 等待授权期间被预检受理的精确临界长度(${acceptedLen})不得触发 CONTEXT_OVERFLOW: ${edgeAns.error}`);
  assert.equal(edge.getCalls(), 2, '被预检受理后必须真正发出第 2 次模型请求');
  assert.equal(edgeAns.revisions?.[0]?.submitted, true, '修订必须实际提交给模型');
  assert.ok(edge.getStep2()?.tools?.some((x) => x.id === 'web.search'), '第 2 次模型请求应包含 web.search');
  assert.ok(edge.getStep2()?.tools?.some((x) => x.id === 'research.record'), '第 2 次模型请求应包含 research.record');

  // 3. 确认 N_accept + 1 立即被预检提前拒绝且保留原票据
  const rejectCheck = await startWaitingApproval('t-wait-plus1');
  assert.throws(() => rejectCheck.db.control('t-wait-plus1', rejectCheck.getRunId(), {
    type: 'supplement',
    text: '@深度研究 ' + 'z'.repeat(acceptedLen + 1),
    mentions: [{ id: 'deep_research', offset: 0 }],
  }), /超出.*上下文容量/);
  rejectCheck.db.control('t-wait-plus1', rejectCheck.getRunId(), { type: 'reject', ticket: rejectCheck.getTicket() });
  const rcDone = await rejectCheck.job;
  assert.equal(rcDone.thread.messages[1]!.status, 'complete');

  // 4. 对照：等待授权期间纯文字 1 字符精度临界追加（不含 @深度研究）同样保持预检与执行一致
  const plainCoarse = await startWaitingApproval('t-wait-plain-c');
  let plainC = 0;
  for (let len = 24000; len >= 14000; len -= 200) {
    try {
      plainCoarse.db.control('t-wait-plain-c', plainCoarse.getRunId(), { type: 'supplement', text: 'p'.repeat(len) });
      plainC = len;
      break;
    } catch { /* 超限继续 */ }
  }
  await plainCoarse.job;
  const plainEdge = await startWaitingApproval('t-wait-plain');
  let plainLen = 0;
  for (let len = Math.min(24000, plainC + 200); len >= plainC; len -= 1) {
    try {
      plainEdge.db.control('t-wait-plain', plainEdge.getRunId(), {
        type: 'supplement',
        text: 'p'.repeat(len),
      });
      plainLen = len;
      break;
    } catch {
      // 超限继续缩小
    }
  }
  assert.ok(plainLen >= 14000);
  const plainDone = await plainEdge.job;
  assert.equal(plainDone.thread.messages[1]!.status, 'complete',
    `纯文字精确临界长度(${plainLen})不得触发 CONTEXT_OVERFLOW: ${plainDone.thread.messages[1]!.error}`);
  assert.equal(plainEdge.getCalls(), 2);
  assert.ok(!plainEdge.getStep2()?.tools?.some((x) => x.id === 'web.search'), '纯文字追加不得授予联网权限');

  // 5. 正在执行工具 (calling_tool，如异步 web.search 返回大段结果) 期间的 1 字符精度临界追加同样无溢出错配
  async function startCallingTool(label: string) {
    const { core: toolCore, db: toolDb } = createEnv(t);
    let tRun = '';
    let tCalls = 0;
    const searchStarted = Promise.withResolvers<void>();
    const searchRelease = Promise.withResolvers<void>();
    toolCore.replace(lookupWeb, async () => {
      searchStarted.resolve();
      await searchRelease.promise;
      return {
        model: 'mock-web',
        text: '已检索到长网页摘要：' + 'S'.repeat(3000),
        pages: [{ title: 'R3', url: 'https://example.invalid/r3' }],
      };
    });
    toolCore.register(generateMessage, async () => {
      tCalls++;
      if (tCalls === 1) {
        return {
          model: 'mock', text: '',
          toolCalls: [{ id: 'ws-001', name: 'web.search', arguments: JSON.stringify({ text: 'alpha beta' }) }],
        };
      }
      return { model: 'mock', text: '工具执行中追加完成。' };
    });
    const tJob = toolDb.ask(label, { type: 'send', question: '查一下', web: true },
      (thread) => { tRun = thread.messages.at(-1)!.run!.id; }, noop);
    await searchStarted.promise;
    return { toolDb, tJob, getRun: () => tRun, getCalls: () => tCalls, release: () => searchRelease.resolve() };
  }
  const ctCoarse = await startCallingTool('t-calling-coarse');
  let ctC = 0;
  for (let len = 22000; len >= 12000; len -= 200) {
    try {
      ctCoarse.toolDb.control('t-calling-coarse', ctCoarse.getRun(), {
        type: 'supplement',
        text: '@深度研究 ' + 'c'.repeat(len),
        mentions: [{ id: 'deep_research', offset: 0 }],
      });
      ctC = len;
      break;
    } catch { /* 超限继续 */ }
  }
  ctCoarse.release();
  await ctCoarse.tJob;
  const ctEdge = await startCallingTool('t-calling-tool');
  let callingAccepted = 0;
  for (let len = Math.min(22000, ctC + 200); len >= ctC; len -= 1) {
    try {
      ctEdge.toolDb.control('t-calling-tool', ctEdge.getRun(), {
        type: 'supplement',
        text: '@深度研究 ' + 'c'.repeat(len),
        mentions: [{ id: 'deep_research', offset: 0 }],
      });
      callingAccepted = len;
      break;
    } catch {
      // 超限继续缩小
    }
  }
  assert.ok(callingAccepted >= 12000, '应找到工具执行期间首个被预检受理的精确临界长度');
  ctEdge.release();
  const tDone = await ctEdge.tJob;
  assert.equal(tDone.thread.messages[1]!.status, 'complete',
    `calling_tool 期间精确临界长度(${callingAccepted})不得触发 CONTEXT_OVERFLOW: ${tDone.thread.messages[1]!.error}`);
  assert.equal(ctEdge.getCalls(), 2);
});

test('CHAT-013 (专项): 同名附件身份、多片段分组、交错顺序、关闭重开与旧记录保守恢复', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chat013-attach-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'chats.sqlite');
  const { core, db } = createEnv(t, dbPath);

  // 1. validateMaterials 严格模式校验内部 attachment 必须为 UUID，绝不允许绝对路径或任意字符串
  const uuid1 = crypto.randomUUID();
  const uuid2 = crypto.randomUUID();
  const uuid3 = crypto.randomUUID();
  const validStrict = validateMaterials([
    { title: 'alpha.txt', location: '第 1 行', text: 'F-Review-000', attachment: uuid1, reusable: true },
    { title: '引用提问', text: '原文', message: uuid2 },
  ], { strictImage: true, strictMessageId: true });
  assert.equal(validStrict[0]!.attachment, uuid1);
  assert.equal(validStrict[1]!.attachment, undefined, '引用资料不得附带文件 attachment 标识');
  assert.throws(() => validateMaterials([
    { title: 'alpha.txt', location: '第 1 行', text: 'x', attachment: 'C:\\Users\\secret\\alpha.txt' },
  ], { strictImage: true, strictMessageId: true }), /无效附件标识/);
  assert.throws(() => validateMaterials([
    { title: 'alpha.txt', location: '第 1 行', text: 'x', attachment: '/etc/passwd' },
  ], { strictImage: true, strictMessageId: true }), /无效附件标识/);

  // 辅助：模拟前端 payload(draft) 从恢复后的 RecoveredPart[] 重新组装发送材料（默认 once=true -> reusable:false）
  const rebuildPayload = (parts: ReturnType<typeof restoreRecoveredParts>['parts']) =>
    parts.flatMap<ReturnType<typeof validateMaterials>[number]>((p) => p.segments
      ? (p.selected ?? p.segments.map((_, i) => i)).map((n) => ({
          title: p.title, ...p.segments![n]!, attachment: p.key, reusable: false,
        }))
      : [{ title: p.title, text: p.text, ...(p.message && { message: p.message }) }]);

  // 2. 场景 A & B（停止回滚 + 失败回滚 + close() 重开）：同名文本 A->B->A、同名图片 A->B->C 与内部标识零泄露
  const imgA = 'data:image/png;base64,QUFBQUFB';
  const imgB = 'data:image/png;base64,QkJCQkJC';
  const imgC = 'data:image/png;base64,Q0NDQ0ND';
  core.register(generateMessage, () => ({ model: 'mock', text: '原完整回答-ORDER' }));
  const base = await db.ask('t-order', { type: 'send', question: '基准问题' }, noop, noop);
  const qId = base.thread.messages[0]!.id;

  // 2a. 重新生成中追加同名文本 alpha(000) -> beta(001) -> alpha(002) -> 停止回滚 -> 恢复 -> 核对实际模型请求
  let runA = '';
  let stepA = 0;
  let origReqA: MessageInput | undefined;
  const gA1 = Promise.withResolvers<void>();
  const gA2 = Promise.withResolvers<void>();
  core.replace(generateMessage, async (input) => {
    stepA++;
    if (stepA === 1) {
      gA1.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    origReqA = input;
    gA2.resolve();
    await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    return { model: 'mock', text: '' };
  });
  const jobA = db.ask('t-order', { type: 'regenerate', target: qId }, (th) => { runA = th.messages[1]!.run!.id; }, noop);
  await gA1.promise;
  db.control('t-order', runA, {
    type: 'supplement',
    text: '请按顺序比较这三份资料',
    materials: [
      { title: 'alpha.txt', location: '第 1 行', text: 'F-Review-000', attachment: uuid1, reusable: true },
      { title: 'beta.txt', location: '第 1 行', text: 'F-Review-001', attachment: uuid2, reusable: true },
      { title: 'alpha.txt', location: '第 1 行', text: 'F-Review-002', attachment: uuid3, reusable: true },
    ],
  });
  await gA2.promise;
  db.stop('t-order');
  const resA = await jobA;
  assert.doesNotMatch(JSON.stringify(origReqA!.messages), /"attachment"\s*:/, '模型请求不得包含内部 attachment 字段');
  const rbA = resA.thread.messages[1]!.rolledBackRevisions!.at(-1)!;
  assert.equal(rbA.materials!.length, 3);
  assert.deepEqual(rbA.materials!.map((m) => m.attachment), [uuid1, uuid2, uuid3]);
  assert.deepEqual(rbA.materials!.map((m) => m.reusable), [false, false, false], '回滚恢复不得保留会话复用授权');

  const restoredA = restoreRecoveredParts(rbA.materials);
  assert.equal(restoredA.hasLocalFiles, true);
  assert.equal(restoredA.parts.length, 3, '同名文本 A->B->A 必须恢复为 3 个独立附件');
  assert.equal(new Set(restoredA.parts.map((p) => p.key)).size, 3);
  assert.deepEqual(restoredA.parts.map((p) => [p.title, p.segments![0]!.text]), [
    ['alpha.txt', 'F-Review-000'],
    ['beta.txt', 'F-Review-001'],
    ['alpha.txt', 'F-Review-002'],
  ]);

  // 单独删除第一个同名附件不影响第二个同名附件
  const afterDeleteFirst = restoredA.parts.filter((p) => p.key !== restoredA.parts[0]!.key);
  assert.equal(afterDeleteFirst.length, 2);
  assert.deepEqual(afterDeleteFirst.map((p) => [p.title, p.segments![0]!.text]), [
    ['beta.txt', 'F-Review-001'],
    ['alpha.txt', 'F-Review-002'],
  ]);

  // 将完整恢复的 3 份资料重新发送，核对实际模型请求顺序与编号对应完全一致
  let resentReqA: MessageInput | undefined;
  core.replace(generateMessage, (input) => { resentReqA = input; return { model: 'mock', text: '重发完成' }; });
  await db.ask('t-order', { type: 'send', question: rbA.text, materials: rebuildPayload(restoredA.parts) }, noop, noop);
  const resentUserA = (resentReqA!.messages.at(-1) as TextMessage).content;
  assert.ok(resentUserA.indexOf('F-Review-000') < resentUserA.indexOf('F-Review-001'));
  assert.ok(resentUserA.indexOf('F-Review-001') < resentUserA.indexOf('F-Review-002'));
  assert.doesNotMatch(resentUserA, /"attachment"\s*:/);

  // 2b. 同名图片 image.png(A) -> ref.png(B) -> image.png(C) + close() 重开持久化 -> 重发核对 images 数组精确一致
  let runImg = '';
  let stepImg = 0;
  const gI1 = Promise.withResolvers<void>();
  const gI2 = Promise.withResolvers<void>();
  core.replace(generateMessage, async (input) => {
    stepImg++;
    if (stepImg === 1) {
      gI1.resolve();
      await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
      return { model: 'mock', text: '' };
    }
    gI2.resolve();
    await new Promise((_, reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason)));
    return { model: 'mock', text: '' };
  });
  const jobImg = db.ask('t-order', { type: 'regenerate', target: qId }, (th) => { runImg = th.messages[1]!.run!.id; }, noop);
  await gI1.promise;
  db.control('t-order', runImg, {
    type: 'supplement',
    text: '比较第一张和第二张图片',
    materials: [
      { title: 'image.png', location: '首帧', text: '图片', imageUrl: imgA, attachment: crypto.randomUUID(), reusable: true },
      { title: 'ref.png', location: '首帧', text: '图片', imageUrl: imgB, attachment: crypto.randomUUID(), reusable: true },
      { title: 'image.png', location: '首帧', text: '图片', imageUrl: imgC, attachment: crypto.randomUUID(), reusable: true },
    ],
  });
  await gI2.promise;
  db.close();
  await jobImg;

  const reopened = new Conversations(dbPath, () => core);
  try {
    const loaded = reopened.list().find((x) => x.id === 't-order')!;
    const rbImg = loaded.messages[1]!.rolledBackRevisions!.find((r) => r.text === '比较第一张和第二张图片')!;
    assert.ok(rbImg && rbImg.materials?.length === 3);
    const restoredImg = restoreRecoveredParts(rbImg.materials);
    assert.equal(restoredImg.parts.length, 3, 'close() 重开后三张同名图片必须恢复为 3 个独立附件');
    let resentImgReq: MessageInput | undefined;
    core.replace(generateMessage, (input) => { resentImgReq = input; return { model: 'mock', text: '图片重发完成' }; });
    await reopened.ask('t-order', { type: 'send', question: rbImg.text, materials: rebuildPayload(restoredImg.parts) }, noop, noop);
    const sentMsg = resentImgReq!.messages.at(-1) as TextMessage;
    assert.deepEqual(sentMsg.images, [imgA, imgB, imgC], '重发后图片二进制顺序必须与原始顺序 A->B->C 逐项一致');
  } finally {
    reopened.close();
  }

  // 3. 纯恢复边界矩阵：相邻同名、三份同名不同内容、单多片段、双同名多片段、交错混合、旧版无 attachment 保守恢复
  const gSingle = crypto.randomUUID();
  const gMulti1 = crypto.randomUUID();
  const gMulti2 = crypto.randomUUID();

  // 3a. 相邻两个同名文件 + 三个同名不同内容文件
  const adj = restoreRecoveredParts([
    { title: 'same.txt', location: '第 1 行', text: 'S-1', attachment: crypto.randomUUID() },
    { title: 'same.txt', location: '第 1 行', text: 'S-2', attachment: crypto.randomUUID() },
    { title: 'same.txt', location: '第 1 行', text: 'S-3', attachment: crypto.randomUUID() },
  ]);
  assert.equal(adj.parts.length, 3);
  assert.deepEqual(adj.parts.map((p) => p.segments![0]!.text), ['S-1', 'S-2', 'S-3']);

  // 3b. 单个多片段文件
  const soloMulti = restoreRecoveredParts([
    { title: 'solo.txt', location: '第 1–50 行', text: 'P1', attachment: gSingle },
    { title: 'solo.txt', location: '第 51–100 行', text: 'P2', attachment: gSingle },
  ]);
  assert.equal(soloMulti.parts.length, 1);
  assert.deepEqual(soloMulti.parts[0]!.selected, [0, 1]);
  assert.deepEqual(soloMulti.parts[0]!.segments!.map((s) => s.text), ['P1', 'P2']);

  // 3c. 两个相邻同名多片段文件 + 引用 + 图片交错排列
  const complex = restoreRecoveredParts([
    { title: 'report.txt', location: '第 1 行', text: 'M1-A', attachment: gMulti1 },
    { title: 'report.txt', location: '第 2 行', text: 'M1-B', attachment: gMulti1 },
    { title: 'report.txt', location: '第 1 行', text: 'M2-A', attachment: gMulti2 },
    { title: 'report.txt', location: '第 2 行', text: 'M2-B', attachment: gMulti2 },
    { title: '引用回答', text: 'Q-MID', message: 'msg-ref-1' },
    { title: 'pic.png', location: '首帧', text: '图片', imageUrl: imgB, attachment: crypto.randomUUID() },
    { title: 'report.txt', location: '第 1 行', text: 'M3-SINGLE', attachment: crypto.randomUUID() },
  ]);
  assert.equal(complex.parts.length, 5);
  assert.deepEqual(complex.parts[0]!.segments!.map((s) => s.text), ['M1-A', 'M1-B']);
  assert.deepEqual(complex.parts[1]!.segments!.map((s) => s.text), ['M2-A', 'M2-B']);
  assert.equal(complex.parts[2]!.message, 'msg-ref-1');
  assert.equal(complex.parts[3]!.segments![0]!.imageUrl, imgB);
  assert.deepEqual(complex.parts[4]!.segments!.map((s) => s.text), ['M3-SINGLE']);

  // 3d. 旧版缺少 attachment 字段的恢复记录：采取保守恢复，绝不按文件名合并或重排
  const legacy = restoreRecoveredParts([
    { title: 'alpha.txt', location: '第 1 行', text: 'OLD-000', reusable: false },
    { title: 'beta.txt', location: '第 1 行', text: 'OLD-001', reusable: false },
    { title: 'alpha.txt', location: '第 1 行', text: 'OLD-002', reusable: false },
    { title: 'alpha.txt', location: '第 2 行', text: 'OLD-003', reusable: false },
  ]);
  assert.equal(legacy.parts.length, 4, '旧版缺少 attachment 字段不得按文件名或相邻位置静默合并');
  assert.deepEqual(legacy.parts.map((p) => p.segments![0]!.text), ['OLD-000', 'OLD-001', 'OLD-002', 'OLD-003']);
});
