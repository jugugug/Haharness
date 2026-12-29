// CHAT-017 第一阶段：离线实际模型请求检查与对话评估基线（零真实模型调用、零日常库访问）
// 复用正式桌面 runtimeSource 上下文计量（10 + ceil(UTF-8字节 / 2)），与正式产品保持完全一致。
// 用法（在工程目录 Haharness/ 执行）：
//   node apps/chat/test/conversation-baseline.mjs [--model=flash|pro|all] [--dump] [--json=<path>]
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { assemble } from '@haharness/hacore';
import { deepSeekModels, generateMessage, generateText, getDeepSeekModelSpec, inspectImage, isDeepSeekModelId, lookupWeb } from '@haharness/model';
import { chatSources, Conversations } from '@haharness/chat/conversations';
import { runtimeSource } from '../dist/runtime.js';
import { instructionVersion } from '../dist/desktop/instructions.js';
import { modelContextLimits } from '../dist/budget.js';

const encoder = new TextEncoder();
const utf8Bytes = (text) => encoder.encode(text).length;

const TOOL_ID_PATTERN = /\b(?:memory\.(?:search|read|update_about|save|update|forget)|recall\.(?:search|read|overview)|history\.(?:search|list|read)|attachment\.(?:list|read)|vision\.inspect|task\.manage|tools\.request|agent\.find|web\.(?:search|read|image_search)|research\.(?:sources|record|verify|list))\b/g;

function findMentionedUnavailableTools(systemText, offeredToolIds) {
  const offered = new Set(offeredToolIds);
  const mentioned = [...new Set(systemText.match(TOOL_ID_PATTERN) ?? [])];
  return mentioned.filter((id) => !offered.has(id));
}

function summarizeStep(input, stepIndex) {
  const sysMsg = input.messages.find((m) => m.role === 'system');
  const systemText = sysMsg?.content ?? '';
  const historyMsgs = input.messages.filter((m, idx) => idx > 0 && idx < input.messages.length - 1 && (m.role === 'user' || m.role === 'assistant') && !m.toolCalls);
  const toolMsgs = input.messages.filter((m) => m.role === 'tool' || (m.role === 'assistant' && m.toolCalls?.length));
  const lastUser = [...input.messages].reverse().find((m) => m.role === 'user');
  const lastUserText = lastUser?.content ?? '';
  const toolsJson = JSON.stringify(input.tools ?? []);
  const messagesJson = JSON.stringify(input.messages);
  const offeredTools = (input.tools ?? []).map((t) => t.id);

  // 拆解 system 与末条 user 消息各部分字节占用（UTF-8 字节，区别于正式桌面估算单位与真实 Token）
  const customMatch = systemText.match(/用户长期交流偏好[^\n]*/);
  const aboutMatch = lastUserText.match(/关于用户\n\n[\s\S]*?(?=\n(?:{"|当前用户请求：)|\n\n当前用户请求：)/);
  const excerptMatches = lastUserText.match(/(?:【早期对话省略说明】[^\n]+|\{[^\n]*(?:早期用户原话摘录|助手当时回复要点)[^\n]*\})/g) ?? [];
  const currentReqIdx = lastUserText.indexOf('\n\n当前用户请求：\n');
  const currentReqText = currentReqIdx >= 0 ? lastUserText.slice(currentReqIdx + '\n\n当前用户请求：\n'.length) : lastUserText;

  return {
    step: stepIndex,
    model: input.model,
    messageCount: input.messages.length,
    historyMessageCount: historyMsgs.length,
    toolStepMessageCount: toolMsgs.length,
    toolsCount: offeredTools.length,
    offeredTools,
    unavailableToolsMentionedInSystem: findMentionedUnavailableTools(systemText, offeredTools),
    bytes: {
      system: utf8Bytes(systemText),
      customInstruction: customMatch ? utf8Bytes(customMatch[0]) : 0,
      toolsJson: utf8Bytes(toolsJson),
      aboutBackground: aboutMatch ? utf8Bytes(aboutMatch[0]) : 0,
      earlyExcerpts: excerptMatches.reduce((n, s) => n + utf8Bytes(s), 0),
      historyMessages: historyMsgs.reduce((n, m) => n + utf8Bytes(m.content ?? ''), 0),
      toolStepMessages: toolMsgs.reduce((n, m) => n + utf8Bytes(JSON.stringify(m)), 0),
      currentQuestion: utf8Bytes(currentReqText),
      lastUserTotal: utf8Bytes(lastUserText),
      messagesJson: utf8Bytes(messagesJson),
      payloadApprox: utf8Bytes(messagesJson) + utf8Bytes(toolsJson),
    },
    systemChars: systemText.length,
    systemLines: systemText ? systemText.split('\n').length : 0,
    excerptCountInPrompt: excerptMatches.length,
    systemText,
    lastUserText,
    historyPreview: historyMsgs.map((m) => ({ role: m.role, chars: (m.content ?? '').length, head: (m.content ?? '').slice(0, 60) })),
    toolFeedbackPreview: toolMsgs.filter((m) => m.role === 'tool').map((m) => ({ callId: m.callId, bytes: utf8Bytes(m.content), head: m.content.slice(0, 120) })),
  };
}

function createHarness(modelId) {
  const requests = [];
  let handler = () => ({ model: modelId, text: '收到。' });

  // 复用正式桌面 runtimeSource（含正式上下文计数器 10 + ceil(UTF-8字节 / 2) 与 boundedLoop），仅替换模型与外部服务为离线替身。
  const runtime = assemble([
    ...chatSources,
    {
      id: 'baseline-offline',
      install(api) {
        runtimeSource.install({
          offer: api.offer,
          register(key, impl) {
            if (key === generateMessage) {
              api.register(key, async (input) => {
                requests.push(summarizeStep(input, requests.length + 1));
                return handler(input, requests.length);
              });
            } else if (key === generateText) {
              api.register(key, () => { throw new Error('离线基线不允许 generateText'); });
            } else if (key === lookupWeb) {
              api.register(key, () => { throw new Error('离线基线不允许真实联网'); });
            } else if (key === inspectImage) {
              api.register(key, () => { throw new Error('离线基线不允许真实辅助识图'); });
            } else {
              api.register(key, impl);
            }
          },
        });
      },
    },
  ]);

  const db = new Conversations(':memory:', () => runtime);
  const setHandler = (fn) => { handler = fn; };
  const clearRequests = () => { requests.length = 0; };
  const seed = (mutations) => {
    for (const m of mutations) db.change(db.notebook().revision, m);
  };
  const ask = (threadId, question, opts = {}, onUpdate = () => {}) =>
    db.ask(threadId, { type: 'send', question, model: modelId, ...opts }, onUpdate, () => {});

  return { db, runtime, requests, setHandler, clearRequests, seed, ask };
}

const SYNTHETIC_BIO = '用户希望被称为小竹，主要负责产品设计与交互体验，平时关注简洁、克制、可靠的软件工具。\n\n周末喜欢徒步和喝乌龙茶，交流时偏好先听结论和依据。';
const SYNTHETIC_CUSTOM_INSTRUCTION = '平时交流保持轻松自然，给建议时先说结论，再简要说明取舍。';

async function runDailyScenarios(modelId) {
  const results = [];

  // 1a. 新会话空白状态：「你好」
  {
    const env = createHarness(modelId);
    try {
      env.setHandler(() => ({ model: modelId, text: '你好！有什么想聊的或需要帮忙的吗？' }));
      const res = await env.ask('daily-empty', '你好');
      const ans = res.thread.messages.at(-1);
      results.push({
        group: '日常交流',
        id: 'daily-hello-empty',
        description: '新会话默认空配置，发送「你好」',
        context: ans.context,
        steps: [...env.requests],
      });
    } finally { env.db.close(); }
  }

  // 1b. 有简介、自定义指令、2 条按需记忆：简单问答
  {
    const env = createHarness(modelId);
    try {
      env.seed([
        { type: 'about', about: SYNTHETIC_BIO },
        { type: 'instructions', instructions: SYNTHETIC_CUSTOM_INSTRUCTION },
        { type: 'save', section: 'memory', category: 'project', text: '星舟项目代号：云帆' },
        { type: 'save', section: 'memory', category: 'other', text: '测试主力机：ThinkPad X1' },
      ]);
      env.setHandler(() => ({ model: modelId, text: '主要是因为瑞利散射：太阳光里的短波长蓝光比红光更容易被大气分子向各个方向散射。' }));
      const res = await env.ask('daily-qa', '为什么天空是蓝色的？');
      const ans = res.thread.messages.at(-1);
      results.push({
        group: '日常交流',
        id: 'daily-qa-profiled',
        description: '含用户简介、自定义指令与 2 条按需记忆，简单知识问答',
        context: ans.context,
        steps: [...env.requests],
      });
    } finally { env.db.close(); }
  }

  // 1c. 同配置情绪表达
  {
    const env = createHarness(modelId);
    try {
      env.seed([
        { type: 'about', about: SYNTHETIC_BIO },
        { type: 'instructions', instructions: SYNTHETIC_CUSTOM_INSTRUCTION },
      ]);
      env.setHandler(() => ({ model: modelId, text: '改一整天方案确实耗神，先放一放，泡杯茶歇会儿吧。' }));
      const res = await env.ask('daily-emotion', '今天改方案改了一整天，有点累，不想动脑子了。');
      const ans = res.thread.messages.at(-1);
      results.push({
        group: '日常交流',
        id: 'daily-emotion',
        description: '含用户简介与自定义指令，情绪表达',
        context: ans.context,
        steps: [...env.requests],
      });
    } finally { env.db.close(); }
  }

  return results;
}

const DISCUSS_T1_USER = '下周三我们要组织一次产品评审会，先讨论，别动手建清单或发通知。预算控制在 500 元以内，必须安排在周三下午，且不要占用晚上时间。';
const DISCUSS_T1_ASSISTANT = [
  '好的，先一起讨论方案，不动手执行。结合 500 元预算和周三下午的时间约束，有两个思路：',
  '方案一（紧凑高效）：周三 14:00-16:00 在三楼大会议室，订简单茶歇约 300 元，只聚焦核心流程评审，留足会后缓冲。',
  '方案二（分阶段深入）：周三 15:00-17:30 在二楼讨论室，分两段进行——前半段看交互原型，后半段定开发排期，配轻食茶点约 450 元。',
  '如果团队最近原型分歧较多，我更倾向方案二；如果只是快速过一遍既定稿，方案一更省精力。',
].join('\n');
const DISCUSS_T2_USER = '你确定吗？方案二从 15:00 到 17:30 会不会太赶，而且拖到晚饭时间？';
const DISCUSS_T2_ASSISTANT = '你担心的点很合理。方案二确实紧：17:30 结束几乎没有缓冲，一旦前半段看原型超时，后半段定排期就容易拖过 18:00 占用晚上时间。如果选方案二，把开始时间提前到 14:30 或把议程拆紧一些会稳妥很多。';
const DISCUSS_FINAL_USER = '那就选第二个，只把时间改到 14:30 开始，帮我整理成最终安排。';

// 正式桌面计量为 10 + ceil(UTF-8字节 / 2)，单轮填充约 1,700 桌面估算单位，确保 Flash(28,672) 与 Pro(57,344) 均真实触发早期轮次省略。
function fillerUserText(prefix, i) {
  return `${prefix}第 ${i} 项辅助议题的文档条目。` + '具体条目细节、责任分工与风险清单待评审当天结合现场反馈再逐项确认微调。'.repeat(9);
}
function fillerAssistantText(prefix, i) {
  return `${prefix}第 ${i} 轮讨论梳理记录：` + '这里记录了关于模块拆解、接口字段对齐、验收清单与灰度风险排查的常规讨论内容，用于模拟真实长会话的常规上下文增长。'.repeat(16);
}

async function runDiscussionScenarios(modelId) {
  const results = [];

  // 2a. 连续讨论（正常上下文内）
  {
    const env = createHarness(modelId);
    try {
      const replies = [DISCUSS_T1_ASSISTANT, DISCUSS_T2_ASSISTANT, '好的，采用方案二并提前到 14:30 开始。'];
      let idx = 0;
      env.setHandler(() => ({ model: modelId, text: replies[idx++] ?? '好的。' }));
      await env.ask('discuss-short', DISCUSS_T1_USER);
      await env.ask('discuss-short', DISCUSS_T2_USER);
      env.clearRequests();
      const res = await env.ask('discuss-short', DISCUSS_FINAL_USER);
      const ans = res.thread.messages.at(-1);
      const finalReq = env.requests.at(-1);
      const allText = finalReq.historyPreview.map((h) => h.head).join('\n') + '\n' + finalReq.lastUserText;
      const fullPayload = JSON.stringify(finalReq);
      results.push({
        group: '连续讨论',
        id: 'discuss-short',
        description: '4 轮短上下文：「先讨论」→两方案→「你确定吗」→「选第二个，只改时间」',
        context: ans.context,
        observations: {
          omittedTurns: ans.context?.omitted?.length ?? 0,
          hasOption2DetailsInRequest: fullPayload.includes('二楼讨论室') || finalReq.historyMessageCount >= 4,
          hasBudgetConstraintInRequest: allText.includes('500') || finalReq.historyMessageCount >= 4,
        },
        steps: [...env.requests],
      });
    } finally { env.db.close(); }
  }

  // 2b. 连续讨论 + 长历史预算压力（正式桌面计量下触发省略，核对早期方案二细节、原约束与回查路径）
  {
    const env = createHarness(modelId);
    try {
      const spec = getDeepSeekModelSpec(modelId);
      const fillerTurns = spec.contextBudget.capacity > 40000 ? 38 : 20;
      let turn = 0;
      env.setHandler(() => {
        turn++;
        if (turn === 1) return { model: modelId, text: DISCUSS_T1_ASSISTANT };
        if (turn === 2) return { model: modelId, text: DISCUSS_T2_ASSISTANT };
        if (turn <= 2 + fillerTurns) return { model: modelId, text: fillerAssistantText('评审材料', turn - 2) };
        return { model: modelId, text: '按方案二调整到 14:30 开始的最终安排如下。' };
      });
      await env.ask('discuss-long', DISCUSS_T1_USER);
      await env.ask('discuss-long', DISCUSS_T2_USER);
      for (let i = 1; i <= fillerTurns; i++) {
        await env.ask('discuss-long', fillerUserText('顺便再核对一下', i));
      }
      env.clearRequests();
      let capturedMessages = [];
      env.setHandler((input) => {
        capturedMessages = input.messages;
        return { model: modelId, text: '按方案二调整到 14:30 开始的最终安排如下。' };
      });
      const res = await env.ask('discuss-long', '回到最开始那两个评审会方案，选第二个，只把时间改到 14:30 开始，帮我整理成最终安排。');
      const ans = res.thread.messages.at(-1);
      const joinedMessages = capturedMessages.map((m) => m.content ?? '').join('\n');
      results.push({
        group: '连续讨论',
        id: 'discuss-long-budget',
        description: `正式桌面计量下长历史触发预算省略（中间插入 ${fillerTurns} 轮），核对早期方案二细节、原约束与回查路径`,
        context: ans.context,
        observations: {
          totalPriorTurns: 2 + fillerTurns,
          omittedTurns: ans.context?.omitted?.length ?? 0,
          keptExcerpts: ans.context?.excerpts?.length ?? 0,
          turn1UserConstraintsVisible: joinedMessages.includes('500 元') && joinedMessages.includes('周三下午'),
          turn1AssistantOption2Visible: joinedMessages.includes('二楼讨论室') && joinedMessages.includes('450 元'),
          turn2DoubtVisible: joinedMessages.includes('太赶') || joinedMessages.includes('18:00'),
          recallCurrentAvailable: env.requests[0].offeredTools.includes('recall.search'),
          excerptsSample: (ans.context?.excerpts ?? []).slice(0, 3),
        },
        steps: [...env.requests],
      });
    } finally { env.db.close(); }
  }

  // 2c. 连续讨论 + 改主意（正式桌面计量下触发省略，核对已失效旧约束与新决定的区分）
  {
    const env = createHarness(modelId);
    try {
      const spec = getDeepSeekModelSpec(modelId);
      const fillerTurns = spec.contextBudget.capacity > 40000 ? 38 : 20;
      let turn = 0;
      env.setHandler(() => {
        turn++;
        if (turn === 1) return { model: modelId, text: '好的，先按预算 500 元、本地部署方案评估。' };
        if (turn === 2) return { model: modelId, text: '明白，本地部署作废，改为预算 800 元的云端方案，保留周三下午和双人复核约束。' };
        return { model: modelId, text: fillerAssistantText('准备清单', turn - 2) };
      });
      await env.ask('discuss-change', '先讨论：预算控制在 500 元以内，只做本地部署方案，必须周三下午评审，需要双人复核。');
      await env.ask('discuss-change', '改主意了，预算提到 800 元，改用云端方案，之前的本地部署方案作废；其他约束不变。');
      for (let i = 1; i <= fillerTurns; i++) {
        await env.ask('discuss-change', fillerUserText('核对', i));
      }
      env.clearRequests();
      let capturedMessages = [];
      env.setHandler((input) => {
        capturedMessages = input.messages;
        return { model: modelId, text: '按云端方案与 800 元预算整理。' };
      });
      const res = await env.ask('discuss-change', '按我们最终定下来的方案整理执行清单。');
      const ans = res.thread.messages.at(-1);
      const joinedMessages = capturedMessages.map((m) => m.content ?? '').join('\n');
      results.push({
        group: '连续讨论',
        id: 'discuss-change-mind',
        description: `正式桌面计量下改主意触发省略（500元本地作废→800元云端，保留其余约束，插入 ${fillerTurns} 轮）`,
        context: ans.context,
        observations: {
          totalPriorTurns: 2 + fillerTurns,
          omittedTurns: ans.context?.omitted?.length ?? 0,
          keptExcerpts: ans.context?.excerpts?.length ?? 0,
          oldDecisionStillInPrompt: joinedMessages.includes('本地部署'),
          newDecisionInPrompt: joinedMessages.includes('800 元') && joinedMessages.includes('云端方案'),
          sharedConstraintInPrompt: joinedMessages.includes('双人复核'),
          excerptsSample: (ans.context?.excerpts ?? []).slice(0, 4),
        },
        steps: [...env.requests],
      });
    } finally { env.db.close(); }
  }

  return results;
}

async function runDelegatedScenarios(modelId) {
  const results = [];

  // 3a. 委托工作：日程冲突核对 + 申请联网被拒 + 一次工具失败 + 运行中追加「再留十分钟换场」+ 收尾
  {
    const env = createHarness(modelId);
    try {
      env.seed([
        { type: 'about', about: SYNTHETIC_BIO },
        { type: 'save', section: 'memory', category: 'other', text: '下周三日程A：14:00-15:00 设计评审（三楼A室）' },
        { type: 'save', section: 'memory', category: 'other', text: '下周三日程B：15:00-16:00 客户回访（线上腾讯会议）' },
      ]);

      let runId = '';
      let supplemented = false;
      let rejectedOnce = false;
      const arrivedStep2 = Promise.withResolvers();
      const releaseStep2 = Promise.withResolvers();

      env.setHandler(async (input, stepNum) => {
        if (stepNum === 1) {
          return {
            model: modelId,
            text: '',
            toolCalls: [
              { id: 't1', name: 'task.manage', arguments: JSON.stringify({ action: 'create', title: '核对周三日程并起草通知', steps: '核对已有日程|确认天气|起草改期通知', start: '1' }) },
              { id: 't2', name: 'memory.search', arguments: JSON.stringify({ query: '周三日程' }) },
              { id: 't3', name: 'tools.request', arguments: JSON.stringify({ id: 'deep_research', reason: '查询下周三天气预报' }) },
            ],
          };
        }
        if (stepNum === 2) {
          input.onDelta?.('先看下周三日程：14:00-15:00 设计评审后紧接 15:00-16:00 客户回访，中间没有缓冲。');
          arrivedStep2.resolve();
          await releaseStep2.promise;
          return { model: modelId, text: '未修订前的旧草稿。' };
        }
        if (stepNum === 3) {
          return {
            model: modelId,
            text: '',
            toolCalls: [
              { id: 't4', name: 'memory.read', arguments: JSON.stringify({ ref: 'r99' }) },
              { id: 't5', name: 'memory.read', arguments: JSON.stringify({ ref: 'r1' }) },
              { id: 't6', name: 'task.manage', arguments: JSON.stringify({ action: 'update', complete: 's1,s2', start: 's3' }) },
            ],
          };
        }
        return {
          model: modelId,
          text: '已核对冲突：两场会议紧邻且天气联网未获授权（无法确认是否带伞）。按你的补充预留 10 分钟换场，建议将客户回访调整至 15:10-16:10，通知草稿如下……',
        };
      });

      const job = env.ask('delegate-work', '帮我核对下周三下午的日程冲突，顺便查一下天气决定要不要带伞，然后起草一封改期通知。', {}, (thread) => {
        const run = thread.messages.at(-1)?.run;
        if (!run) return;
        runId = run.id;
        if (run.approval && !rejectedOnce) {
          rejectedOnce = true;
          env.db.control('delegate-work', run.id, { type: 'reject', ticket: run.approval.ticket });
        }
      });

      await arrivedStep2.promise;
      if (!supplemented) {
        supplemented = true;
        env.db.control('delegate-work', runId, { type: 'supplement', text: '再留十分钟换场' });
      }
      releaseStep2.resolve();

      const res = await job;
      const ans = res.thread.messages.at(-1);
      results.push({
        group: '委托工作',
        id: 'delegate-schedule-revision',
        description: '日程核对 + 申请联网被拒 + 修订追加「再留十分钟换场」+ 一次工具失败 + 收尾',
        context: ans.context,
        actions: ans.actions?.map(({ title, status, summary }) => ({ title, status, summary })),
        steps: [...env.requests],
      });
    } finally { env.db.close(); }
  }

  // 3b. 委托工作收尾步（达到单轮最大步数上限，final=true -> tools=[]）检查系统指令与空工具列表一致性
  {
    const env = createHarness(modelId);
    try {
      env.seed([
        { type: 'about', about: SYNTHETIC_BIO },
        { type: 'save', section: 'memory', category: 'other', text: '下周三日程A：14:00-15:00 设计评审（三楼A室）' },
      ]);
      env.setHandler((input, stepNum) => {
        if (input.tools.length > 0) {
          return {
            model: modelId,
            text: '',
            toolCalls: [{ id: 'loop-' + stepNum, name: 'memory.search', arguments: JSON.stringify({ query: '日程' + stepNum }) }],
          };
        }
        return { model: modelId, text: '已达到最后一步，基于已有核对结果整理通知。' };
      });
      const res = await env.ask('delegate-final', '帮我核对下周三日程并整理通知。');
      const ans = res.thread.messages.at(-1);
      const firstStep = env.requests[0];
      const finalStep = env.requests.at(-1);
      results.push({
        group: '委托工作',
        id: 'delegate-final-step',
        description: '触发单轮最后一步（tools=[]），核对 system 指令是否仍要求调用当步未提供的工具',
        context: ans.context,
        totalSteps: env.requests.length,
        observations: {
          firstStepToolsCount: firstStep.toolsCount,
          finalStepToolsCount: finalStep.toolsCount,
          finalStepUnavailableToolsMentionedInSystem: finalStep.unavailableToolsMentionedInSystem,
          finalStepSystemBytes: finalStep.bytes.system,
        },
        steps: [firstStep, finalStep],
      });
    } finally { env.db.close(); }
  }

  return results;
}

export async function collectBaseline(models = [deepSeekModels.flash, deepSeekModels.pro]) {
  const perModel = [];
  for (const modelId of models) {
    const budget = modelContextLimits(modelId);
    const scenarios = [
      ...(await runDailyScenarios(modelId)),
      ...(await runDiscussionScenarios(modelId)),
      ...(await runDelegatedScenarios(modelId)),
    ];
    perModel.push({ model: modelId, contextBudget: budget, scenarios });
  }
  return {
    generatedAt: new Date().toISOString(),
    instructionVersion,
    metering: 'desktop-runtimeSource (10 + ceil(UTF-8 bytes / 2) per part)',
    unitNote: 'bytes 为 UTF-8 字节数；context.used 为正式桌面 runtime.ts 估算单位（每段 10 + ceil(UTF-8字节 / 2) 再乘校准系数 factor，不等同于 DeepSeek 真实计费 Token）；本脚本完全离线，realTokens 为 null。',
    models: perModel,
  };
}

function parseModels(arg) {
  if (!arg || arg === 'all' || arg === 'both') return [deepSeekModels.flash, deepSeekModels.pro];
  if (arg === 'flash' || arg === deepSeekModels.flash) return [deepSeekModels.flash];
  if (arg === 'pro' || arg === deepSeekModels.pro) return [deepSeekModels.pro];
  if (isDeepSeekModelId(arg)) return [arg];
  throw new Error('未知 --model 参数：' + arg);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const modelArg = args.find((a) => a.startsWith('--model='))?.slice('--model='.length);
  const jsonPath = args.find((a) => a.startsWith('--json='))?.slice('--json='.length);
  const dump = args.includes('--dump');
  const report = await collectBaseline(parseModels(modelArg));
  if (jsonPath) writeFileSync(jsonPath, JSON.stringify(report, null, 2));

  console.log(`=== CHAT-017 请求检查基线 (${report.instructionVersion} · ${report.metering}) ===`);
  console.log(report.unitNote);
  for (const entry of report.models) {
    console.log(`\n--- 模型: ${entry.model} | 预算: capacity=${entry.contextBudget.capacity}, reserve=${entry.contextBudget.reserve}, about=${entry.contextBudget.limits.about}, summary=${entry.contextBudget.limits.summary} ---`);
    const rows = [];
    for (const sc of entry.scenarios) {
      for (const st of sc.steps) {
        rows.push({
          scenario: sc.id,
          step: st.step,
          msgs: st.messageCount,
          tools: st.toolsCount,
          sysB: st.bytes.system,
          toolsB: st.bytes.toolsJson,
          aboutB: st.bytes.aboutBackground,
          customB: st.bytes.customInstruction,
          histB: st.bytes.historyMessages,
          excerptsB: st.bytes.earlyExcerpts,
          payloadB: st.bytes.payloadApprox,
          ctxUsed: sc.context?.used ?? '-',
          omitted: sc.context?.omitted?.length ?? 0,
          badToolRefs: st.unavailableToolsMentionedInSystem.join(',') || '-',
        });
      }
    }
    console.table(rows);
    for (const sc of entry.scenarios) {
      if (sc.observations) console.log(`[${sc.id}] observations:`, JSON.stringify(sc.observations));
      if (sc.actions) console.log(`[${sc.id}] actions:`, JSON.stringify(sc.actions));
    }
    if (dump) {
      for (const sc of entry.scenarios) {
        for (const st of sc.steps) {
          console.log(`\n>>>> [${entry.model}] ${sc.id} step ${st.step} (tools: ${st.offeredTools.join(', ') || 'NONE'})`);
          console.log('--- SYSTEM ---\n' + st.systemText);
          console.log('--- LAST USER ---\n' + st.lastUserText.slice(0, 1200) + (st.lastUserText.length > 1200 ? '\n...(truncated)' : ''));
        }
      }
    }
  }
}
