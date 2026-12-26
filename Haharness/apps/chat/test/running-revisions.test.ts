import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHacore } from '@haharness/hacore';
import { generateMessage, lookupWeb, ModelError, type MessageInput, type TextMessage } from '@haharness/model';
import { boundedLoop, runLoop } from '@haharness/loop';
import { summarizeTask } from '@haharness/ability';
import { Conversations } from '@haharness/chat/conversations';
import { DatabaseSync } from 'node:sqlite';
import { sqliteMemory } from '@haharness/memory';

const noop = () => {};
const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function createEnv(t: TestContext, path = ':memory:') {
  const core = createHacore();
  core.register(runLoop, boundedLoop);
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

  // 关闭自动学习，验证自然「接着上面写」不会凭原问题继承显式写入或联网授权
  db.change(db.notebook().revision, { type: 'options', key: 'learn', value: false });
  await db.ask('ctrl-continue', { type: 'send', question: '接着上面写' }, noop, noop);
  const contReq = requests.at(-1)!;
  assert.match(JSON.stringify(contReq.messages), /最近未完成的本会话问答仅供按需接续/);
  assert.match(JSON.stringify(contReq.messages), /标志-POEM99/);
  assert.ok(!contReq.tools.some((tool) => tool.id.startsWith('web.')), '自然续写不得恢复旧联网授权');
  assert.ok(!contReq.tools.some((tool) => tool.id === 'memory.save'), '自然续写不得凭旧问题继承写入授权');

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
  core.register(lookupWeb, ({ text }) => {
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
