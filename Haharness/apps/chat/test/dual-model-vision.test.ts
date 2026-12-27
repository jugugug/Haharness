import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assemble } from '@haharness/hacore';
import { installContext } from '@haharness/context';
import { boundedLoop, runLoop } from '@haharness/loop';
import {
  generateMessage,
  inspectImage,
  lookupWeb,
  ModelError,
  type MessageInput,
  type VisionInspectInput,
} from '@haharness/model';
import { Conversations, chatSources } from '@haharness/chat/conversations';

const noop = () => {};
const cardPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const cardMaterial = (reusable = true) => ({
  title: 'kite-card.png',
  location: '图片',
  text: '图片（蓝底卡片）',
  imageUrl: cardPng,
  reusable,
});

function desktopCounter() {
  return {
    estimated: true,
    count: ({ parts }: { parts: readonly string[] }) =>
      parts.reduce((n, text) => n + 10 + Math.ceil(Buffer.byteLength(text) / 2), 0),
  };
}

test('同一张虚构图卡：Flash 原生路径收到图片；Pro 辅助路径仅收到校验引用与 Flash 读取结果，拦截路径注入并限制重复查询', async (t) => {
  const modelReqs: MessageInput[] = [];
  const visionReqs: VisionInspectInput[] = [];

  const runtime = assemble([...chatSources, {
    id: 'mock-vision',
    install(api) {
      installContext(api, desktopCounter());
      api.register(runLoop, boundedLoop);
      api.register(inspectImage, (input) => {
        visionReqs.push(input);
        return {
          model: 'deepseek-flash',
          text: '卡片为蓝底白字，中间印有 KITE 839。',
          promptTokens: 150,
          totalTokens: 210,
        };
      });
      api.register(generateMessage, (input) => {
        modelReqs.push(input);
        const last = input.messages.at(-1)!;
        if (input.model === 'deepseek-v4-pro' && last.role === 'user') {
          return {
            model: 'deepseek-v4-pro',
            text: '',
            toolCalls: [
              { id: 'bad-path', name: 'vision.inspect', arguments: JSON.stringify({ ref: '../a.png', question: '偷读本机路径' }) },
              { id: 'v1', name: 'vision.inspect', arguments: JSON.stringify({ ref: 'img1', question: '识别卡片颜色和文字' }) },
            ],
            totalTokens: 300,
          };
        }
        return { model: input.model!, text: '核对完成：蓝底白字 KITE 839（辅助识图结果）。', totalTokens: 120 };
      });
    },
  }]);

  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());

  // 1. Flash 原生路径：直接收到图片像素，不提供 vision.inspect，0 次辅助识图调用
  const flashRes = await db.ask('flash-img', {
    type: 'send',
    question: '这张图里写着什么？',
    model: 'deepseek-flash',
    materials: [cardMaterial(true)],
  }, noop, noop);
  assert.equal(flashRes.thread.messages.at(-1)?.status, 'complete');
  const flashUser = modelReqs[0]?.messages.find((m) => m.role === 'user');
  assert.deepEqual(flashUser && 'images' in flashUser ? flashUser.images : undefined, [cardPng]);
  assert.equal(modelReqs[0]?.tools.some((tool) => tool.id === 'vision.inspect'), false);
  assert.equal(visionReqs.length, 0);

  // 2. Pro 辅助路径（已显式允许）：Pro 绝不收到原始像素，只收到 img1 引用和 vision.inspect
  modelReqs.length = 0;
  const proRes = await db.ask('pro-img', {
    type: 'send',
    question: '识别卡片颜色和文字',
    model: 'deepseek-v4-pro',
    assistVision: true,
    materials: [cardMaterial(true)],
  }, noop, noop);
  const proReply = proRes.thread.messages.at(-1)!;
  assert.equal(proReply.status, 'complete');
  assert.equal(proReply.requestedModel, 'deepseek-v4-pro');
  assert.equal(proReply.model, 'deepseek-v4-pro');
  assert.equal(proReply.localOnly, true);
  // Pro 任何一步都未收到原始 images 字段
  for (const req of modelReqs) {
    assert.ok(req.messages.every((m) => !('images' in m && m.images?.length)), 'Pro 不应直接接收原始图片数据');
  }
  assert.match(modelReqs[0]!.messages.find((m) => m.role === 'user')!.content, /"图片引用":"img1"/);
  assert.ok(modelReqs[0]!.tools.some((tool) => tool.id === 'vision.inspect'));
  // 路径注入被权限层拦截，仅 img1 实际调用了 Flash 辅助识图（且只收图片与问题，不含对话历史）
  assert.equal(visionReqs.length, 1);
  assert.deepEqual(visionReqs[0]?.images, [cardPng]);
  assert.equal(visionReqs[0]?.question, '识别卡片颜色和文字');
  // 辅助结果、服务标注与费用统计进入任务回执与总用量
  const visionAction = proReply.actions?.find((a) => a.title.includes('辅助识图') && a.status === 'success');
  assert.ok(visionAction);
  assert.equal(visionAction.auxiliary, 'DeepSeek Flash');
  assert.equal(visionAction.tokens, 210);
  assert.equal(proReply.totalTokens, 300 + 210 + 120);
  const receipt = modelReqs[1]!.messages.find((m) => m.role === 'tool' && m.callId === 'v1')!;
  assert.match(receipt.content, /KITE 839/);
  assert.match(receipt.content, /DeepSeek Flash/);
  const deniedPath = modelReqs[1]!.messages.find((m) => m.role === 'tool' && m.callId === 'bad-path')!;
  assert.match(deniedPath.content, /denied/);
});

test('Pro 辅助识图未预授权时弹出确认、拒绝零外发、取消中止底图外发、失败明确提示，且若 Pro 原生支持图片优先走原生路径', async (t) => {
  const visionStarted = Promise.withResolvers<void>();
  let visionCalls = 0;
  let mode: 'ok' | 'fail' | 'hold' = 'ok';

  const runtime = assemble([...chatSources, {
    id: 'mock-vision-guard',
    install(api) {
      installContext(api, desktopCounter());
      api.register(runLoop, boundedLoop);
      api.register(inspectImage, (input) => {
        visionCalls++;
        if (mode === 'fail') throw new ModelError('DeepSeek 服务暂时不可用（HTTP 503）。', 'MODEL_SERVER');
        if (mode === 'hold') {
          visionStarted.resolve();
          return new Promise<never>((_, reject) =>
            input.signal!.addEventListener('abort', () => reject(input.signal!.reason), { once: true }));
        }
        return { model: 'deepseek-flash', text: '观察结果：绿色图标。', totalTokens: 80 };
      });
      api.register(generateMessage, (input) => {
        const last = input.messages.at(-1)!;
        if (last.role === 'user' && input.tools.some((tool) => tool.id === 'vision.inspect')) {
          return {
            model: 'deepseek-v4-pro',
            text: '',
            toolCalls: [{ id: 'v-ask', name: 'vision.inspect', arguments: JSON.stringify({ ref: 'img1', question: '什么颜色？' }) }],
          };
        }
        return { model: input.model!, text: last.role === 'tool' ? `收到工具回执：${last.content}` : '直接原生看图完成' };
      });
    },
  }]);

  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());

  // 1. 未预授权 -> 等待确认 -> 拒绝 -> 零外发
  let decided = false;
  const rejected = await db.ask('reject-v', {
    type: 'send', question: '看这张图', model: 'deepseek-v4-pro', materials: [cardMaterial(false)],
  }, (thread) => {
    const run = thread.messages.at(-1)?.run;
    if (!decided && run?.approval && 'choice' in run.approval && run.approval.choice.id === 'vision.inspect') {
      decided = true;
      queueMicrotask(() => db.control('reject-v', run.id, { type: 'reject', ticket: run.approval!.ticket }));
    }
  }, noop);
  assert.equal(visionCalls, 0);
  assert.match(rejected.thread.messages.at(-1)!.content, /denied/);

  // 2. 辅助识图失败 -> 明确记录失败原因，不伪造结果
  mode = 'fail';
  const failed = await db.ask('fail-v', {
    type: 'send', question: '看这张图', model: 'deepseek-v4-pro', assistVision: true, materials: [cardMaterial(false)],
  }, noop, noop);
  assert.equal(visionCalls, 1);
  assert.equal(failed.thread.messages.at(-1)?.actions?.[0]?.status, 'failed');
  assert.match(failed.thread.messages.at(-1)?.actions?.[0]?.summary ?? '', /辅助识图（DeepSeek Flash）失败/);

  // 3. 运行中取消 -> 立即中止底图外发，不再有新请求
  mode = 'hold';
  const job = db.ask('cancel-v', {
    type: 'send', question: '看这张图', model: 'deepseek-v4-pro', assistVision: true, materials: [cardMaterial(false)],
  }, noop, noop);
  await visionStarted.promise;
  db.stop('cancel-v');
  const stopped = await job;
  assert.equal(stopped.thread.messages.at(-1)?.status, 'stopped');
  assert.equal(visionCalls, 2);

  // 4. 若未来 Pro 原生支持图片，优先走原生路径不调用辅助识图
  mode = 'ok';
  const nativeProDb = new Conversations(':memory:', () => runtime, 'search', { supportsImage: () => true });
  t.after(() => nativeProDb.close());
  const nativeRes = await nativeProDb.ask('native-pro', {
    type: 'send', question: '原生看图', model: 'deepseek-v4-pro', materials: [cardMaterial(false)],
  }, noop, noop);
  assert.equal(nativeRes.thread.messages.at(-1)?.content, '直接原生看图完成');
  assert.equal(visionCalls, 2); // 零新增辅助识图调用
});

test('Pro 图片追问全生命周期：紧邻追问、隔轮追问（经 attachment.list/read）、删除后不再外发或暴露工具', async (t) => {
  const visionCalls: VisionInspectInput[] = [];
  const modelReqs: MessageInput[] = [];

  const runtime = assemble([...chatSources, {
    id: 'mock-followup',
    install(api) {
      installContext(api, desktopCounter());
      api.register(runLoop, boundedLoop);
      api.register(inspectImage, (input) => {
        visionCalls.push(input);
        return { model: 'deepseek-flash', text: '蓝底白字 KITE 839', totalTokens: 90 };
      });
      api.register(generateMessage, (input) => {
        modelReqs.push(input);
        const last = input.messages.at(-1)!;
        if (input.model === 'deepseek-v4-pro' && last.role === 'user') {
          if (input.tools.some((tool) => tool.id === 'vision.inspect')) {
            return {
              model: 'deepseek-v4-pro',
              text: '',
              toolCalls: [{ id: 'vi-' + modelReqs.length, name: 'vision.inspect', arguments: JSON.stringify({ ref: 'img1', question: '核对底色' }) }],
            };
          }
          if (last.content.includes('隔轮追问') && input.tools.some((tool) => tool.id === 'attachment.list')) {
            return {
              model: 'deepseek-v4-pro',
              text: '',
              toolCalls: [{ id: 'al-' + modelReqs.length, name: 'attachment.list', arguments: '{}' }],
            };
          }
        }
        if (last.role === 'tool' && last.callId.startsWith('al-')) {
          return {
            model: 'deepseek-v4-pro',
            text: '',
            toolCalls: [{ id: 'ar-' + modelReqs.length, name: 'attachment.read', arguments: JSON.stringify({ id: 1 }) }],
          };
        }
        if (last.role === 'tool' && last.callId.startsWith('ar-')) {
          const parsed = JSON.parse(last.content);
          return {
            model: 'deepseek-v4-pro',
            text: '',
            toolCalls: [{ id: 'vi2-' + modelReqs.length, name: 'vision.inspect', arguments: JSON.stringify({ ref: parsed.data.imageRef, question: '隔轮核对底色' }) }],
          };
        }
        return { model: input.model!, text: '回答完毕' };
      });
    },
  }]);

  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());

  // 首轮：Flash 上传可复用卡片
  const t1 = await db.ask('chain', {
    type: 'send', question: '记住这张卡', model: 'deepseek-flash', materials: [cardMaterial(true)],
  }, noop, noop);
  const firstUserId = t1.thread.messages[0]!.id;

  // 紧邻追问（Pro）：自动复用上一轮图片，直接经 img1 调用 Flash 辅助识图
  const t2 = await db.ask('chain', {
    type: 'send', question: '紧邻追问底色', model: 'deepseek-v4-pro', assistVision: true,
  }, noop, noop);
  assert.equal(t2.thread.messages.at(-1)?.reused?.length, 1);
  assert.equal(visionCalls.length, 1);

  // 中间加一轮无图纯对话，再切回 Pro 隔轮追问 -> 通过 attachment.list -> attachment.read(返回 imageRef) -> vision.inspect 取图
  await db.ask('chain', { type: 'send', question: '谢谢', model: 'deepseek-flash', skipFiles: true }, noop, noop);
  const t4 = await db.ask('chain', {
    type: 'send', question: '隔轮追问：重看最早那张图的颜色', model: 'deepseek-v4-pro', assistVision: true,
  }, noop, noop);
  assert.equal(t4.thread.messages.at(-1)?.status, 'complete');
  assert.equal(visionCalls.length, 2);
  assert.equal(visionCalls[1]?.question, '隔轮核对底色');

  // 删除图片本地副本后再追问 -> 不再暴露 attachment.* 或 vision.inspect，且零新外发
  db.detach('chain', firstUserId, 0);
  modelReqs.length = 0;
  await db.ask('chain', {
    type: 'send', question: '删除后再问图片颜色', model: 'deepseek-v4-pro', assistVision: true,
  }, noop, noop);
  assert.equal(visionCalls.length, 2);
  assert.equal(modelReqs[0]!.tools.some((tool) => tool.id === 'vision.inspect' || tool.id === 'attachment.list'), false);
});

test('Pro 共用同一套来源与 Loop：研究批准/拒绝、粘贴提及无授权、记忆写入防重与主模型不串用', async (t) => {
  let webCalls = 0;
  const seenModels: string[] = [];
  const runtime = assemble([...chatSources, {
    id: 'mock-pro-parity',
    install(api) {
      installContext(api, desktopCounter());
      api.register(runLoop, boundedLoop);
      api.register(lookupWeb, () => {
        webCalls++;
        return {
          model: 'deepseek-flash',
          text: '公开网页摘要：Hacore 保持通用。',
          pages: [{ url: 'https://example.org/hacore', title: 'Hacore 架构' }],
          totalTokens: 75,
        };
      });
      api.register(generateMessage, (input) => {
        seenModels.push(input.model ?? '');
        const last = input.messages.at(-1)!;
        if (last.role === 'user' && last.content.includes('申请研究')) {
          return {
            model: 'deepseek-v4-pro',
            text: '',
            toolCalls: [{ id: 'req-' + seenModels.length, name: 'tools.request', arguments: JSON.stringify({ id: 'deep_research', reason: '查公开资料' }) }],
          };
        }
        if (last.role === 'tool' && last.callId.startsWith('req-') && input.tools.some((tool) => tool.id === 'web.search')) {
          return {
            model: 'deepseek-v4-pro',
            text: '',
            toolCalls: [{ id: 'ws-' + seenModels.length, name: 'web.search', arguments: JSON.stringify({ text: 'Hacore 架构' }) }],
          };
        }
        if (last.role === 'user' && last.content.includes('项目代号青松')) {
          return {
            model: 'deepseek-v4-pro',
            text: '',
            toolCalls: [
              { id: 'ms1', name: 'memory.save', arguments: JSON.stringify({ text: '项目代号青松', category: 'project' }) },
              { id: 'ms2', name: 'memory.save', arguments: JSON.stringify({ text: '项目代号青松', category: 'project' }) },
            ],
          };
        }
        return { model: 'deepseek-v4-pro', text: 'Pro 已完成' };
      });
    },
  }]);

  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());

  // 1. 粘贴 @深度研究 不授权联网
  await db.ask('paste', { type: 'send', question: '请用 @深度研究 查一下', model: 'deepseek-v4-pro' }, noop, noop);
  assert.equal(webCalls, 0);

  // 2. 拒绝深度研究申请 -> 零联网
  let handledReject = false;
  await db.ask('deny-r', { type: 'send', question: '请申请研究', model: 'deepseek-v4-pro' }, (thread) => {
    const run = thread.messages.at(-1)?.run;
    if (!handledReject && run?.approval) {
      handledReject = true;
      queueMicrotask(() => db.control('deny-r', run.id, { type: 'reject', ticket: run.approval!.ticket }));
    }
  }, noop);
  assert.equal(webCalls, 0);

  // 3. 批准深度研究申请 -> 走独立 DeepSeek Search 服务并标记辅助服务，主模型全程保持 Pro
  let handledApprove = false;
  const approved = await db.ask('ok-r', { type: 'send', question: '请申请研究', model: 'deepseek-v4-pro' }, (thread) => {
    const run = thread.messages.at(-1)?.run;
    if (!handledApprove && run?.approval) {
      handledApprove = true;
      queueMicrotask(() => db.control('ok-r', run.id, { type: 'approve', ticket: run.approval!.ticket }));
    }
  }, noop);
  assert.equal(webCalls, 1);
  const webAction = approved.thread.messages.at(-1)?.actions?.find((a) => a.title === '联网搜索');
  assert.equal(webAction?.auxiliary, 'DeepSeek Search');
  assert.equal(approved.thread.messages.at(-1)?.model, 'deepseek-v4-pro');

  // 4. Pro 记忆写入防重
  await db.ask('mem', { type: 'send', question: '请记住项目代号青松', model: 'deepseek-v4-pro' }, noop, noop);
  assert.equal(db.notebook().notes.length, 1);

  // 全部主模型调用未串用 Flash
  assert.ok(seenModels.every((m) => m === 'deepseek-v4-pro'));
});
