// MODEL-001 五阶段真实 DeepSeek API 联调脚本（仅在显式授权后运行，不随 npm run check 执行）。
// 仅使用虚构/合成/公开测试材料与独立临时环境，严格计量全部 DeepSeek 出站请求（含失败、中断与辅助服务），绝不输出或泄露密钥。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assemble } from '@haharness/hacore';
import { summarizeTask } from '@haharness/ability';
import {
  createDeepSeek,
  createDeepSeekAsr,
  createDeepSeekImageSearch,
  createDeepSeekMessages,
  createDeepSeekOcr,
  createDeepSeekTts,
  createDeepSeekVision,
  createDeepSeekWeb,
  generateMessage,
  generateText,
  getDeepSeekBalance,
  inspectImage,
  listDeepSeekModels,
  lookupWeb,
  ModelError,
  recognizeOcr,
  resolveDeepSeekModels,
  searchImages,
  synthesizeSpeech,
  transcribeAudio,
  verifyDeepSeekAccount,
} from '@haharness/model';
import {
  Conversations,
  DeepSeekAccountManager,
  chatSources,
  runHostAsr,
  runHostImageSearch,
  runHostOcr,
  runHostTts,
} from '@haharness/chat/conversations';
import { createRuntime, createRuntimeSource, readExternalConfig } from '../dist/runtime.js';
import { parseDocument } from '../dist/desktop/documents.js';
import { card, labeledCard, report, twoPageScan } from './fixtures.mjs';

if (process.argv[2] !== '--live') {
  throw new Error('真实 DeepSeek API 联调需要显式传入 --live，且必须已获得当轮费用授权。');
}

const capArg = Number(process.argv.find((a) => a.startsWith('--cap='))?.slice(6) || 100);
if (!Number.isInteger(capArg) || capArg < 1 || capArg > 300) {
  throw new Error('无效 --cap 参数（允许 1..300）。');
}
const stageArg = process.argv.find((a) => a.startsWith('--stage='))?.slice(8) || 'all';
const wantStages = stageArg === 'all'
  ? new Set(['1', '2', '3', '4', '5'])
  : new Set(stageArg.split(',').map((s) => s.trim()).filter(Boolean));
const onlyArg = process.argv.find((a) => a.startsWith('--only='))?.slice(7) || '';
const onlyCases = onlyArg ? new Set(onlyArg.split(',').map((s) => s.trim()).filter(Boolean)) : null;
const outPath = process.argv.find((a) => a.startsWith('--out='))?.slice(6) || 'build/model-001-live-report.json';

const external = readExternalConfig();
if (!external.apiKey) {
  throw new Error('未在环境变量 DEEPSEEK_API_KEY 或 Haharness/.env 中检测到可用密钥（本脚本不输出密钥）。');
}
const apiKey = external.apiKey;
const keySource = external.source;

// 全局拦截 fetch，严格统计并限制所有指向 DeepSeek 的出站请求（含失败、重试、中断、账户与独立媒体服务）
const realFetch = globalThis.fetch.bind(globalThis);
const calls = [];
let outboundCount = 0;

function classifyCall(pathname, bodyObj) {
  if (pathname.endsWith('/models')) return 'account:models';
  if (pathname.endsWith('/user/balance')) return 'account:balance';
  if (pathname.endsWith('/beta/chat/completions')) return 'beta:prefix';
  if (pathname.endsWith('/v1/tools/search')) {
    const t = bodyObj?.type;
    if (t === 'text_to_image' || t === 'image_to_image') return `tool:image_search:${t}`;
    return 'tool:web_search';
  }
  if (pathname.endsWith('/v1/tools/fetch')) return 'tool:web_fetch';
  if (pathname.endsWith('/v1/tools/ocr')) return 'tool:ocr';
  if (pathname.endsWith('/v1/tools/asr')) return 'tool:asr';
  if (pathname.endsWith('/v1/tools/tts')) return 'tool:tts';
  if (pathname.endsWith('/chat/completions')) {
    const model = String(bodyObj?.model || 'unknown');
    if (bodyObj?.response_format?.type === 'json_object') return `chat:json:${model}`;
    return `chat:${model}`;
  }
  return `other:${pathname}`;
}

globalThis.fetch = async (input, init = {}) => {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const parsed = new URL(urlStr);
  if (!parsed.hostname.endsWith('deepseek.com')) {
    throw new Error(`测试期间禁止向非 DeepSeek 域名发请求：${parsed.hostname}`);
  }
  if (outboundCount >= capArg) {
    throw new Error(`已达到本轮实测硬上限 ${capArg} 次出站请求，拒绝继续外发。`);
  }
  outboundCount++;
  const seq = outboundCount;
  let bodyObj;
  if (typeof init?.body === 'string') {
    try { bodyObj = JSON.parse(init.body); } catch { /* non-json */ }
  }
  const category = classifyCall(parsed.pathname, bodyObj);
  const started = Date.now();
  const entry = {
    seq,
    category,
    method: init?.method || 'GET',
    path: parsed.pathname,
    model: bodyObj?.model,
    thinking: bodyObj?.thinking?.type,
    effort: bodyObj?.reasoning_effort,
    status: 0,
    ok: false,
    ms: 0,
  };
  calls.push(entry);
  try {
    const res = await realFetch(input, init);
    entry.status = res.status;
    entry.ok = res.ok;
    entry.ms = Date.now() - started;
    return res;
  } catch (err) {
    entry.ms = Date.now() - started;
    entry.error = err instanceof Error ? err.message : String(err);
    throw err;
  }
};

const results = [];
const failures = [];
const noop = () => {};

function checkNoKeyLeak(value, label) {
  const str = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  if (str.includes(apiKey)) {
    throw new Error(`严重安全问题：${label} 中泄露了真实密钥！`);
  }
}

async function runCase(stage, name, fn) {
  if (onlyCases && name !== 'account-verify-models-and-balance' && !onlyCases.has(name)) {
    return undefined;
  }
  const before = outboundCount;
  const started = Date.now();
  try {
    const detail = await fn();
    checkNoKeyLeak(detail, name);
    const entry = { stage, name, pass: true, requests: outboundCount - before, ms: Date.now() - started, ...detail };
    results.push(entry);
    console.log(`\n[PASS][S${stage}] ${name} (${entry.requests} req, ${entry.ms}ms)`, JSON.stringify(detail));
    return detail;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    checkNoKeyLeak(msg, `${name}:error`);
    const entry = {
      stage,
      name,
      pass: false,
      requests: outboundCount - before,
      ms: Date.now() - started,
      error: msg,
      code: err instanceof ModelError ? err.code : undefined,
      status: err instanceof ModelError ? err.status : undefined,
    };
    failures.push(entry);
    results.push(entry);
    console.error(`\n[FAIL][S${stage}] ${name} (${entry.requests} req, ${entry.ms}ms)`, JSON.stringify(entry));
    return undefined;
  }
}

let startBalance;
let endBalance;
let resolvedModels = [];
let rawModelsList = [];
const tempDir = mkdtempSync(join(tmpdir(), 'haharness-m001-live-'));

try {
  // === 始终先记录初始模型列表与余额（如仅跑单阶段也便于准确核对费用与可用模型） ===
  const verified = await runCase(1, 'account-verify-models-and-balance', async () => {
    const v = await verifyDeepSeekAccount({ apiKey });
    rawModelsList = v.models;
    resolvedModels = resolveDeepSeekModels(v.models);
    startBalance = v.balance;
    assert.ok(v.models.length > 0, 'GET /models 应至少返回一个模型');
    assert.ok(v.balance, 'GET /user/balance 应返回余额结构');
    return {
      keySource,
      rawModelCount: v.models.length,
      rawModels: v.models,
      resolvedModels: resolvedModels.map((m) => ({
        id: m.id,
        available: m.available,
        supportsImage: m.supportsImage,
        efforts: m.efforts,
        effortVerified: m.effortVerified,
        defaultEffort: m.defaultEffort,
        contextWindow: m.contextWindow,
      })),
      balance: v.balance,
    };
  });

  // =========================================================================
  // 第一阶段：账户管理、安全存储模拟、无效密钥鉴权拒绝与 Runtime 切换
  // =========================================================================
  if (wantStages.has('1')) {
    await runCase(1, 'account-invalid-key-rejected', async () => {
      await assert.rejects(
        listDeepSeekModels({ apiKey: 'sk-invalid-live-check-000000000000' }),
        (err) => err instanceof ModelError && err.code === 'MODEL_AUTH',
      );
      return { rejectedAs: 'MODEL_AUTH' };
    });

    await runCase(1, 'account-manager-temp-save-refresh-delete', async () => {
      const cipher = {
        isAvailable: () => true,
        encrypt: (plain) => Buffer.from('enc:' + plain, 'utf8'),
        decrypt: (blob) => {
          const s = blob.toString('utf8');
          if (!s.startsWith('enc:')) throw new Error('corrupt');
          return s.slice(4);
        },
      };
      const mgr = new DeepSeekAccountManager({
        filePath: join(tempDir, 'account.json'),
        cipher,
        sources: chatSources,
        readExternal: () => ({ apiKey: '', source: 'none' }),
      });
      const saved = await mgr.save(apiKey);
      assert.equal(saved.status.configured, true);
      assert.equal(saved.status.source, 'saved');
      assert.ok(saved.status.availableModels.length > 0);
      assert.ok(!JSON.stringify(saved).includes(apiKey), '状态快照绝不可含明文密钥');
      const refreshed = await mgr.refresh();
      assert.equal(refreshed.configured, true);
      assert.ok(refreshed.balance?.balances?.length > 0);
      const removed = mgr.remove();
      assert.equal(removed.deleted, true);
      assert.equal(removed.status.configured, false);
      return {
        savedSource: saved.status.source,
        maskedKey: saved.status.maskedKey,
        modelsCount: saved.status.availableModels.length,
        refreshedBalance: refreshed.balance?.balances,
        removedDeleted: removed.deleted,
        removedConfigured: removed.status.configured,
      };
    });
  }

  // =========================================================================
  // 第二阶段：Flash / Pro 双模型、实际支持思考强度档位、思考工具往返与会话隔离
  // =========================================================================
  if (wantStages.has('2')) {
    const core = createRuntime(() => ({ apiKey }));
    const flashOpt = resolvedModels.find((m) => m.id === 'deepseek-flash');
    const proOpt = resolvedModels.find((m) => m.id === 'deepseek-v4-pro');

    // 2a. Flash 各支持思考档位流式实测
    if (flashOpt?.available) {
      for (const effort of flashOpt.efforts) {
        await runCase(2, `flash-effort-${effort}`, async () => {
          let deltas = 0;
          let thinkingSignals = 0;
          const res = await core.run(generateMessage, {
            model: 'deepseek-flash',
            reasoningEffort: effort,
            thinking: effort !== 'off',
            messages: [{ role: 'user', content: '只回复数字：17 加 25 等于几？' }],
            tools: [],
            onDelta: () => { deltas++; },
            onThinking: () => { thinkingSignals++; },
          });
          assert.match(res.text, /42/);
          return {
            requestedModel: 'deepseek-flash',
            returnedModel: res.model,
            effort,
            deltas,
            thinkingSignals,
            promptTokens: res.promptTokens,
            totalTokens: res.totalTokens,
            cacheHitTokens: res.cacheHitTokens,
            cacheMissTokens: res.cacheMissTokens,
            textPreview: res.text.slice(0, 60),
          };
        });
      }
    }

    // 2b. Pro 各支持思考档位流式实测
    if (proOpt?.available) {
      for (const effort of proOpt.efforts) {
        await runCase(2, `pro-effort-${effort}`, async () => {
          let deltas = 0;
          let thinkingSignals = 0;
          const res = await core.run(generateMessage, {
            model: 'deepseek-v4-pro',
            reasoningEffort: effort,
            thinking: effort !== 'off',
            messages: [{ role: 'user', content: '只回复数字：19 加 23 等于几？' }],
            tools: [],
            onDelta: () => { deltas++; },
            onThinking: () => { thinkingSignals++; },
          });
          assert.match(res.text, /42/);
          return {
            requestedModel: 'deepseek-v4-pro',
            returnedModel: res.model,
            effort,
            deltas,
            thinkingSignals,
            promptTokens: res.promptTokens,
            totalTokens: res.totalTokens,
            cacheHitTokens: res.cacheHitTokens,
            cacheMissTokens: res.cacheMissTokens,
            textPreview: res.text.slice(0, 60),
          };
        });
      }
    }

    // 2c. 深度思考模式下工具调用往返（验证 Flash 与 Pro 的 reasoning_content 协议回传）与流式取消
    const thinkingEffort = flashOpt?.efforts.includes('low')
      ? 'low'
      : flashOpt?.efforts.find((e) => e !== 'off');
    if (flashOpt?.available && thinkingEffort) {
      await runCase(2, 'thinking-tool-roundtrip', async () => {
        const runtime = assemble([...chatSources, createRuntimeSource(() => ({ apiKey }))]);
        const db = new Conversations(':memory:', () => runtime);
        try {
          const rev = db.notebook().revision;
          db.change(rev, { type: 'save', text: '测试项目代号是银杏918', category: 'project', usage: 'lookup' });
          const res = await db.ask('s2-think-tool', {
            type: 'send',
            question: '请先查阅我的个人记忆，告诉我测试项目代号是什么。',
            model: 'deepseek-flash',
            thinkingEffort,
            thinking: true,
          }, noop, noop);
          const reply = res.thread.messages.at(-1);
          assert.equal(reply.status, 'complete', reply.error);
          assert.match(reply.content, /银杏\s*918/);
          assert.ok((reply.actions?.length ?? 0) >= 1, 'Flash 应实际调用记忆检索/读取工具');

          // Pro 深度思考工具往返
          let proToolTitles = [];
          if (proOpt?.available) {
            const proRes = await db.ask('s2-pro-think-tool', {
              type: 'send',
              question: '请先查阅我的个人记忆，告诉我测试项目代号是什么。',
              model: 'deepseek-v4-pro',
              thinkingEffort,
              thinking: true,
            }, noop, noop);
            const proReply = proRes.thread.messages.at(-1);
            assert.equal(proReply.status, 'complete', proReply.error);
            assert.match(proReply.content, /银杏\s*918/);
            assert.ok((proReply.actions?.length ?? 0) >= 1, 'Pro 应实际调用记忆检索/读取工具');
            proToolTitles = proReply.actions.map((a) => a.title);
          }

          // 流式请求中途取消（不抛密钥、不重试）
          const ac = new AbortController();
          let gotDelta = false;
          await assert.rejects(
            core.run(generateMessage, {
              model: 'deepseek-flash',
              reasoningEffort: 'off',
              thinking: false,
              messages: [{ role: 'user', content: '请从 1 数到 200，每行一个数字。' }],
              tools: [],
              signal: ac.signal,
              onDelta: () => {
                if (!gotDelta) {
                  gotDelta = true;
                  ac.abort();
                }
              },
            }),
            (err) => err instanceof ModelError || (err instanceof Error && /abort|停止|中断/i.test(err.message)),
          );

          return {
            flashModel: reply.model,
            flashThinkingConfirmed: reply.thinkingConfirmed,
            flashActions: reply.actions?.map((a) => a.title),
            proActions: proToolTitles,
            streamAbortedCleanly: gotDelta,
            totalTokens: reply.totalTokens,
          };
        } finally {
          db.close();
        }
      });
    }
  }

  // =========================================================================
  // 第三阶段：双模型贯通（记忆、Task、视觉原生 + Pro 辅助识图）
  // =========================================================================
  if (wantStages.has('3')) {
    const runtime = assemble([...chatSources, createRuntimeSource(() => ({ apiKey }))]);
    const flashOpt = resolvedModels.find((m) => m.id === 'deepseek-flash');
    const proOpt = resolvedModels.find((m) => m.id === 'deepseek-v4-pro');
    const kiteSegments = await parseDocument('kite.png', Uint8Array.from(card()));
    const kiteUrl = kiteSegments[0].imageUrl;
    const pdfSegments = await parseDocument('report.pdf', Uint8Array.from(report()));

    // 3a. Flash 原生识图 + 混合 PDF 扫描页
    if (flashOpt?.available) {
      await runCase(3, 'flash-native-vision-card-and-pdf', async () => {
        const db = new Conversations(':memory:', () => runtime);
        try {
          const r1 = await db.ask('s3-flash-vis', {
            type: 'send',
            question: '请告诉我图片里的字母数字和背景颜色。',
            model: 'deepseek-flash',
            thinkingEffort: 'off',
            thinking: false,
            materials: [{ title: 'kite.png', location: kiteSegments[0].location, text: '图片', imageUrl: kiteUrl }],
          }, noop, noop);
          const a1 = r1.thread.messages.at(-1);
          assert.equal(a1.status, 'complete', a1.error);
          assert.match(a1.content, /KITE\s*839/i);
          assert.match(a1.content, /蓝/);

          const r2 = await db.ask('s3-flash-pdf', {
            type: 'send',
            question: '请告诉我 South 的数字是多少，以及扫描页图形的颜色。',
            model: 'deepseek-flash',
            thinkingEffort: 'off',
            thinking: false,
            materials: pdfSegments.map((s) => ({ title: 'report.pdf', ...s })),
          }, noop, noop);
          const a2 = r2.thread.messages.at(-1);
          assert.equal(a2.status, 'complete', a2.error);
          assert.match(a2.content, /716/);
          assert.match(a2.content, /绿/);
          return {
            cardAnswer: a1.content.slice(0, 80),
            pdfAnswer: a2.content.slice(0, 80),
            cardTokens: a1.totalTokens,
            pdfTokens: a2.totalTokens,
          };
        } finally {
          db.close();
        }
      });
    }

    // 3b. 直接验证 inspectImage 辅助识图能力
    await runCase(3, 'vision-inspect-capability-direct', async () => {
      const core = createRuntime(() => ({ apiKey }));
      const res = await core.run(inspectImage, {
        question: '读取图片中的英文和数字，并说明背景颜色。',
        images: [kiteUrl],
      });
      assert.match(res.text, /KITE\s*839/i);
      return {
        model: res.model,
        text: res.text.slice(0, 100),
        totalTokens: res.totalTokens,
      };
    });

    // 3c. Pro 视觉路径（若 Pro 为纯文本模型则验证 Flash 辅助识图完整链路；若 Pro 支持原生图像则验证原生链路）
    if (proOpt?.available) {
      await runCase(3, 'pro-vision-flow', async () => {
        const db = new Conversations(':memory:', () => runtime);
        try {
          const res = await db.ask('s3-pro-vis', {
            type: 'send',
            question: '请查看这张图片并告诉我上面的代号和背景颜色。',
            model: 'deepseek-v4-pro',
            thinkingEffort: 'off',
            thinking: false,
            assistVision: true,
            materials: [{ title: 'kite.png', location: kiteSegments[0].location, text: '图片', imageUrl: kiteUrl }],
          }, noop, noop);
          const ans = res.thread.messages.at(-1);
          assert.equal(ans.status, 'complete', ans.error);
          assert.match(ans.content, /KITE\s*839/i);
          return {
            proSupportsImage: proOpt.supportsImage,
            returnedModel: ans.model,
            auxiliaryModels: ans.auxiliaryModels,
            toolSteps: ans.run?.steps?.map((s) => s.tool),
            answer: ans.content.slice(0, 100),
            totalTokens: ans.totalTokens,
          };
        } finally {
          db.close();
        }
      });
    }

    // 3c-2. Pro 辅助识图审批确认流（assistVision 默认关闭 -> 触发确认卡 -> 批准后由 Flash 辅助识图）
    if (proOpt?.available && !proOpt.supportsImage) {
      await runCase(3, 'pro-vision-approval-flow', async () => {
        const db = new Conversations(':memory:', () => runtime);
        let sawApproval = false;
        try {
          const res = await db.ask('s3-pro-approve', {
            type: 'send',
            question: '请核对这张图片的字母数字。',
            model: 'deepseek-v4-pro',
            thinkingEffort: 'off',
            thinking: false,
            materials: [{ title: 'kite.png', location: kiteSegments[0].location, text: '图片', imageUrl: kiteUrl }],
          }, (thread) => {
            const run = thread.messages.at(-1)?.run;
            if (run?.approval && !sawApproval) {
              sawApproval = true;
              db.control('s3-pro-approve', run.id, { type: 'approve', ticket: run.approval.ticket });
            }
          }, noop);
          const ans = res.thread.messages.at(-1);
          assert.equal(ans.status, 'complete', ans.error);
          assert.equal(sawApproval, true, '未预授权 assistVision 时应触发辅助识图确认卡');
          assert.match(ans.content, /KITE\s*839/i);
          return {
            sawApproval,
            returnedModel: ans.model,
            actions: ans.actions?.map((a) => ({ title: a.title, auxiliary: a.auxiliary, status: a.status })),
            totalTokens: ans.totalTokens,
          };
        } finally {
          db.close();
        }
      });
    }

    // 3d. Pro 共用同一套来源与 Loop 执行 Task 多步排期核对 + 记忆写入/跨会话召回
    if (proOpt?.available) {
      await runCase(3, 'pro-agent-task-and-memory', async () => {
        const db = new Conversations(':memory:', () => runtime);
        try {
          const taskQ = '@Task 请先创建任务清单分步核对：甲场 09:00-10:00，乙场 09:40-10:30，找出重叠时段和分钟数，并逐项更新任务进度直到结项。';
          const taskRes = await db.ask('s3-pro-task', {
            type: 'send',
            question: taskQ,
            model: 'deepseek-v4-pro',
            thinkingEffort: 'off',
            thinking: false,
            mentions: [{ id: 'manage.task', offset: 0 }],
          }, noop, noop);
          const taskAns = taskRes.thread.messages.at(-1);
          assert.equal(taskAns.status, 'complete', taskAns.error);
          assert.match(taskAns.content, /9:40|09:40/);
          assert.match(taskAns.content, /20/);
          const lastTask = taskAns.run?.tasks?.at(-1);
          const summary = lastTask ? summarizeTask(lastTask) : undefined;

          const memRes = await db.ask('s3-pro-mem', {
            type: 'send',
            question: '请记住，我叫青岚，这是测试虚构称呼。',
            model: 'deepseek-v4-pro',
            thinkingEffort: 'off',
            thinking: false,
          }, noop, noop);
          const memAns = memRes.thread.messages.at(-1);
          assert.equal(memAns.status, 'complete', memAns.error);
          const saved = db.notebook().notes.filter((f) => f.text.includes('青岚'));
          assert.ok(saved.length === 1, `期望保存 1 条称呼记忆，实际 ${saved.length}`);

          // 新会话验证 Pro 直接通过基础记忆认识称呼（零多余检索/写入）
          const followRes = await db.ask('s3-pro-mem-follow', {
            type: 'send',
            question: '我让你怎么称呼我？',
            model: 'deepseek-v4-pro',
            thinkingEffort: 'off',
            thinking: false,
          }, noop, noop);
          const followAns = followRes.thread.messages.at(-1);
          assert.equal(followAns.status, 'complete', followAns.error);
          assert.match(followAns.content, /青岚/);

          return {
            taskProgress: summary ? `${summary.completed}/${summary.total} (${summary.label})` : 'none',
            taskActions: taskAns.actions?.map((a) => a.title),
            memSavedCount: saved.length,
            followAnswer: followAns.content.slice(0, 60),
            followActions: followAns.actions?.length ?? 0,
          };
        } finally {
          db.close();
        }
      });
    }
  }

  // =========================================================================
  // 第四阶段：独立 Search / Fetch、图片搜索（文搜图 + 图搜图）、OCR 与联网 Agent 贯通
  // =========================================================================
  if (wantStages.has('4')) {
    const core = createRuntime(() => ({ apiKey }));
    const runtime = assemble([...chatSources, createRuntimeSource(() => ({ apiKey }))]);

    let fetchedCandidateUrl;
    await runCase(4, 'standalone-web-search-and-fetch', async () => {
      const searchRes = await core.run(lookupWeb, { kind: 'search', text: 'SQLite WAL mode official documentation' });
      assert.equal(searchRes.mode, 'search');
      assert.ok(searchRes.pages.length > 0, '独立 Search 应返回至少一条公开来源');
      fetchedCandidateUrl = searchRes.pages.find((s) => s.url.includes('sqlite.org'))?.url ?? searchRes.pages[0].url;
      const fetchRes = await core.run(lookupWeb, { kind: 'read', text: fetchedCandidateUrl });
      assert.equal(fetchRes.mode, 'fetch');
      assert.ok(fetchRes.text.length > 50, '独立 Fetch 应返回有效正文');
      return {
        searchCount: searchRes.pages.length,
        firstUrls: searchRes.pages.slice(0, 3).map((s) => s.url),
        fetchedUrl: fetchedCandidateUrl,
        fetchedChars: fetchRes.text.length,
        fetchedTitle: fetchRes.pages[0]?.title,
      };
    });

    await runCase(4, 'standalone-image-search-text-and-image', async () => {
      const textImg = await core.run(searchImages, {
        kind: 'text_to_image',
        query: 'SQLite database architecture diagram',
        count: 3,
      });
      assert.ok(textImg.results.length > 0, '以文搜图应返回公开图片元数据');
      assert.ok(textImg.results[0].pageUrl.startsWith('http'), '图片搜索命中必须含合法 pageUrl');

      const kiteSeg = (await parseDocument('kite.png', Uint8Array.from(card())))[0];
      const imgImg = await runHostImageSearch(core, {
        confirmed: true,
        imageDataUrl: kiteSeg.imageUrl,
        count: 3,
      });
      return {
        textToImageCount: textImg.results.length,
        sampleHit: textImg.results[0]
          ? {
              title: textImg.results[0].title,
              siteName: textImg.results[0].siteName,
              pageUrl: textImg.results[0].pageUrl,
              hasImageUrl: !!textImg.results[0].imageUrl,
            }
          : null,
        imageToImageCount: imgImg.results.length,
      };
    });

    await runCase(4, 'multi-page-ocr-live', async () => {
      const scanSegs = await parseDocument('two-page-scan.pdf', Uint8Array.from(twoPageScan()));
      assert.equal(scanSegs.length, 2);
      const twoCards = [
        (await parseDocument('p1.png', Uint8Array.from(labeledCard('PAGE-1 ALPHA', '#145ea8', 420, 160))))[0],
        (await parseDocument('p2.png', Uint8Array.from(labeledCard('PAGE-2 BETA', '#087352', 420, 160))))[0],
      ];
      const multiOcr = await runHostOcr(core, {
        confirmed: true,
        title: 'two-page.pdf',
        purpose: 'text_recognition',
        pages: [
          { location: '第 1 页', imageUrl: twoCards[0].imageUrl },
          { location: '第 2 页', imageUrl: twoCards[1].imageUrl },
        ],
      });
      assert.equal(multiOcr.complete, true, JSON.stringify(multiOcr));
      assert.equal(multiOcr.okCount, 2);
      assert.match(multiOcr.pages[0].text, /ALPHA/i);
      assert.match(multiOcr.pages[1].text, /BETA/i);
      return {
        okCount: multiOcr.okCount,
        page1: multiOcr.pages[0].text,
        page2: multiOcr.pages[1].text,
        inTok: multiOcr.inputTokens,
        outTok: multiOcr.outputTokens,
      };
    });

    // 4e. Pro 联网检索与抓取贯通 + Agent 以文搜图
    await runCase(4, 'agent-web-pro-and-image-tool', async () => {
      const db = new Conversations(':memory:', () => runtime);
      const beforeSearch = calls.filter((c) => c.category === 'tool:web_search').length;
      const beforeFetch = calls.filter((c) => c.category === 'tool:web_fetch').length;
      const beforeFlashChat = calls.filter((c) => c.category === 'chat:deepseek-flash').length;
      try {
        const res = await db.ask('s4-pro-web', {
          type: 'send',
          question: '请先搜索并实际打开阅读 https://www.sqlite.org/wal.html 页面，确认 WAL 模式下读写是否互相阻塞，用两句话回答并标明来源。',
          model: 'deepseek-v4-pro',
          web: true,
          thinkingEffort: 'off',
          thinking: false,
        }, noop, noop);
        const ans = res.thread.messages.at(-1);
        assert.equal(ans.status, 'complete', ans.error);
        const webFetchDelta = calls.filter((c) => c.category === 'tool:web_fetch').length - beforeFetch;
        const webSearchDelta = calls.filter((c) => c.category === 'tool:web_search').length - beforeSearch;
        const extraFlashDelta = calls.filter((c) => c.category === 'chat:deepseek-flash').length - beforeFlashChat;
        assert.equal(extraFlashDelta, 0, 'Pro 联网检索与抓取绝不得触发额外 Flash 搜索推理');
        assert.ok(webFetchDelta + webSearchDelta >= 1, '应实际调用独立 Search/Fetch 接口');
        assert.ok((ans.pages?.length ?? 0) >= 1, '回答元数据应记录网页来源 pages');

        // Agent 联网以文搜图（无本地文件）
        const beforeImgSearch = calls.filter((c) => c.category === 'tool:image_search:text_to_image').length;
        const imgRes = await db.ask('s4-agent-img', {
          type: 'send',
          question: '请使用图片搜索工具（web.image_search）帮我找 2 张公开的 SQLite 架构示意图，列出网页标题和链接即可。',
          model: 'deepseek-flash',
          web: true,
          thinkingEffort: 'off',
          thinking: false,
        }, noop, noop);
        const imgAns = imgRes.thread.messages.at(-1);
        assert.equal(imgAns.status, 'complete', imgAns.error);
        const imgSearchDelta = calls.filter((c) => c.category === 'tool:image_search:text_to_image').length - beforeImgSearch;

        return {
          proWebSearchCalls: webSearchDelta,
          proWebFetchCalls: webFetchDelta,
          extraFlashCalls: extraFlashDelta,
          proPagesCount: ans.pages?.length ?? 0,
          proActions: ans.actions?.map((a) => a.title),
          agentImgSearchCalls: imgSearchDelta,
          agentImgActions: imgAns.actions?.map((a) => a.title),
        };
      } finally {
        db.close();
      }
    });

    await runCase(4, 'standalone-ocr-text-and-layout', async () => {
      const textCardSeg = (await parseDocument('ocr-card.png', Uint8Array.from(labeledCard('ORDER-7429 OK', '#1e3a5f', 480, 180))))[0];
      const ocrText = await runHostOcr(core, {
        confirmed: true,
        title: 'ocr-card.png',
        purpose: 'text_recognition',
        pages: [{ location: '第 1 页', imageUrl: textCardSeg.imageUrl }],
      });
      assert.equal(ocrText.complete, true, JSON.stringify(ocrText));
      assert.match(ocrText.pages[0].text, /7429/);

      const ocrLayout = await runHostOcr(core, {
        confirmed: true,
        title: 'ocr-card.png',
        purpose: 'rich_layout_recognition',
        pages: [{ location: '第 1 页', imageUrl: textCardSeg.imageUrl }],
      });
      assert.equal(ocrLayout.complete, true, JSON.stringify(ocrLayout));
      assert.match(ocrLayout.pages[0].text, /7429/);
      return {
        textOcr: { status: ocrText.pages[0].status, text: ocrText.pages[0].text, finishReason: ocrText.pages[0].finishReason, inTok: ocrText.inputTokens, outTok: ocrText.outputTokens },
        layoutOcr: { status: ocrLayout.pages[0].status, text: ocrLayout.pages[0].text, finishReason: ocrLayout.pages[0].finishReason },
      };
    });

    // 4d. 联网 Agent 流程（Flash 显式开启联网搜索并引用来源，验证零额外搜索推理）
    await runCase(4, 'agent-web-search-e2e', async () => {
      const db = new Conversations(':memory:', () => runtime);
      const beforeTools = calls.filter((c) => c.category.startsWith('tool:web_')).length;
      try {
        const res = await db.ask('s4-web', {
          type: 'send',
          question: '请联网查询 SQLite 官方文档中 WAL 模式的全称是什么，并用一句话回答并标明来源。',
          model: 'deepseek-flash',
          web: true,
          thinkingEffort: 'off',
          thinking: false,
        }, noop, noop);
        const ans = res.thread.messages.at(-1);
        assert.equal(ans.status, 'complete', ans.error);
        assert.match(ans.content, /Write-Ahead\s*Log/i);
        const webToolCalls = calls.filter((c) => c.category.startsWith('tool:web_')).length - beforeTools;
        assert.ok(webToolCalls >= 1, '应实际调用独立 Search/Fetch 接口');
        return {
          webToolCalls,
          webSourcesCount: ans.webSources?.length ?? 0,
          toolSteps: ans.run?.steps?.map((s) => s.tool),
          answer: ans.content.slice(0, 120),
        };
      } finally {
        db.close();
      }
    });
  }

  // =========================================================================
  // 第五阶段：TTS -> ASR 语音闭环、JSON Output、Beta 前缀续写与 KV Cache 实测
  // =========================================================================
  if (wantStages.has('5')) {
    const core = createRuntime(() => ({ apiKey }));

    // 5a. TTS（Stella WAV + Markdown 可见正文单次提取 + Tide PCM）-> 合成音频喂入真实 ASR 闭环验证
    await runCase(5, 'tts-and-asr-roundtrip', async () => {
      const markdownWithHidden = [
        '你好，今天的项目代号是星河三零五。 <!-- HIDDEN-COMMENT-NEVER-SPEAK -->',
        '',
        '[test]:',
        '  https://example.org/HIDDEN-REF',
        '',
        '[^unused]: HIDDEN-FOOTNOTE',
      ].join('\n');

      const wavOut = await runHostTts(core, {
        confirmed: true,
        text: markdownWithHidden,
        voiceId: 'stella',
        format: 'wav',
      });
      assert.equal(wavOut.format, 'wav');
      assert.ok(wavOut.audio.byteLength > 1000, 'TTS WAV 应返回有效音频字节');

      const pcmOut = await runHostTts(core, {
        confirmed: true,
        text: '测试男声输出。',
        voiceId: 'tide',
        format: 'pcm',
      });
      assert.equal(pcmOut.format, 'pcm');
      assert.ok(pcmOut.audio.byteLength > 500, 'TTS PCM 应返回有效音频字节');

      // 将真实 TTS 合成的 WAV 直接送入真实 ASR 进行语音转写闭环校验
      const asrOut = await runHostAsr(core, {
        confirmed: true,
        fileName: 'tts-roundtrip.wav',
        mimeType: 'audio/wav',
        bytes: wavOut.audio,
      });
      assert.ok(asrOut.text.length > 0, 'ASR 应返回非空转写结果');
      assert.ok(!/HIDDEN-COMMENT|HIDDEN-REF|HIDDEN-FOOTNOTE/i.test(asrOut.text), '转写结果不得包含隐藏内容');

      return {
        stellaWavBytes: wavOut.audio.byteLength,
        tidePcmBytes: pcmOut.audio.byteLength,
        asrText: asrOut.text,
        asrDurationMs: asrOut.durationMs,
        asrRequestId: asrOut.requestId,
      };
    });

    // 5b. 显式 JSON Output（generateText + generateMessage）
    await runCase(5, 'json-output-live', async () => {
      const r1 = await core.run(generateText, {
        model: 'deepseek-flash',
        responseFormat: 'json_object',
        messages: [
          { role: 'system', content: '你必须仅输出合法 JSON 对象，字段为 code（字符串）和 count（数字）。' },
          { role: 'user', content: '请以 JSON 返回 code 为 "H901"、count 为 3 的对象。' },
        ],
      });
      const obj1 = JSON.parse(r1.text);
      assert.equal(obj1.code, 'H901');
      assert.equal(obj1.count, 3);

      const r2 = await core.run(generateMessage, {
        model: 'deepseek-flash',
        responseFormat: 'json_object',
        thinkingEffort: 'off',
        thinking: false,
        tools: [],
        messages: [
          { role: 'system', content: '仅输出合法 JSON 对象，包含 ok: true 与 tag: "live"。' },
          { role: 'user', content: '输出 JSON 对象。' },
        ],
      });
      const obj2 = JSON.parse(r2.text);
      assert.equal(obj2.ok, true);
      assert.equal(obj2.tag, 'live');
      return { generateTextObj: obj1, generateMessageObj: obj2 };
    });

    // 5c. Beta 对话前缀续写（流式与整段，隔离走 /beta/chat/completions）
    await runCase(5, 'beta-prefix-completion-live', async () => {
      const prefix = '```python\n';
      const rNonStream = await core.run(generateText, {
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '请用 Python 写一个名为 add(a, b) 返回两数之和的简短函数。' }],
        prefixCompletion: { prefix, stop: ['```'] },
      });
      assert.ok(rNonStream.text.trim().length > 0);
      assert.ok(!rNonStream.text.startsWith(prefix), '续写正文不应重复前缀');
      assert.match(rNonStream.text, /def\s+add\b/);

      let streamed = '';
      const rStream = await core.run(generateMessage, {
        model: 'deepseek-flash',
        thinkingEffort: 'off',
        thinking: false,
        tools: [],
        messages: [{ role: 'user', content: '请用 Python 写一个名为 mul(a, b) 返回两数之积的简短函数。' }],
        prefixCompletion: { prefix, stop: ['```'] },
        onDelta: (d) => { streamed += d; },
      });
      assert.ok(rStream.text.trim().length > 0);
      assert.equal(streamed, rStream.text);
      assert.match(rStream.text, /def\s+mul\b/);
      return {
        nonStreamContinuation: rNonStream.text.trim().slice(0, 80),
        streamContinuation: rStream.text.trim().slice(0, 80),
      };
    });

    // 5d. KV Cache 命中统计实测（两轮共享 >1200 tokens 的虚构前缀）
    await runCase(5, 'kv-cache-stats-live', async () => {
      const longFictionalGuide = Array.from(
        { length: 70 },
        (_, i) => `条目 ${String(i + 1).padStart(2, '0')}：虚构测试站点「青松站-${i + 1}」位于模拟网格 (${i + 10}, ${i + 20})，标准巡检周期为每 ${i % 5 + 1} 天一次，记录代号 SIM-${1000 + i}。`,
      ).join('\n');
      const r1 = await core.run(generateMessage, {
        model: 'deepseek-flash',
        thinkingEffort: 'off',
        thinking: false,
        tools: [],
        messages: [
          { role: 'system', content: '以下是虚构测试手册：\n' + longFictionalGuide },
          { role: 'user', content: '青松站-10 的记录代号是什么？只答代号。' },
        ],
      });
      const r2 = await core.run(generateMessage, {
        model: 'deepseek-flash',
        thinkingEffort: 'off',
        thinking: false,
        tools: [],
        messages: [
          { role: 'system', content: '以下是虚构测试手册：\n' + longFictionalGuide },
          { role: 'user', content: '青松站-20 的记录代号是什么？只答代号。' },
        ],
      });
      assert.match(r1.text, /SIM-1009/);
      assert.match(r2.text, /SIM-1019/);
      return {
        round1: { prompt: r1.promptTokens, total: r1.totalTokens, hit: r1.cacheHitTokens, miss: r1.cacheMissTokens },
        round2: { prompt: r2.promptTokens, total: r2.totalTokens, hit: r2.cacheHitTokens, miss: r2.cacheMissTokens },
      };
    });
  }

  // 记录结束余额（若剩余额度允许）
  if (outboundCount < capArg) {
    try {
      endBalance = await getDeepSeekBalance({ apiKey });
    } catch { /* ignore */ }
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

const byCategory = {};
for (const c of calls) {
  byCategory[c.category] = (byCategory[c.category] ?? 0) + 1;
}

const summary = {
  generatedAt: new Date().toISOString(),
  stages: [...wantStages],
  cap: capArg,
  outboundCount,
  passed: results.filter((r) => r.pass).length,
  failed: failures.length,
  byCategory,
  startBalance,
  endBalance,
  results,
  calls,
};

writeFileSync(outPath, JSON.stringify(summary, null, 2), 'utf8');
console.log('\n=== MODEL-001 LIVE SUMMARY ===');
console.log(JSON.stringify({
  outboundCount: summary.outboundCount,
  cap: summary.cap,
  passed: summary.passed,
  failed: summary.failed,
  byCategory: summary.byCategory,
  startBalance: summary.startBalance,
  endBalance: summary.endBalance,
  reportFile: outPath,
}, null, 2));

if (failures.length > 0) {
  process.exitCode = 1;
}
