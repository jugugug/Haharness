// MODEL-001 五阶段真实 DeepSeek API 联调脚本（仅在显式授权后运行，不随 npm run check 执行）。
// 仅使用虚构/合成/公开测试材料与独立临时环境，严格计量全部 DeepSeek 出站请求（含失败、中断与辅助服务），绝不输出或泄露密钥。
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assemble } from '@haharness/hacore';
import { summarizeTask } from '@haharness/ability';
import {
  generateMessage,
  generateText,
  getDeepSeekBalance,
  inspectImage,
  listDeepSeekModels,
  lookupWeb,
  ModelError,
  resolveDeepSeekModels,
  searchImages,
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

/**
 * 进程内随机 AES-256-GCM 临时加密器：
 * 密钥仅驻留内存并在测试结束后清零，绝不写入磁盘。即使进程被强杀（SIGKILL）导致临时目录残留，
 * 落盘密文在缺少内存随机密钥的情况下也无法还原真实 API Key。
 */
export function createEphemeralCipher() {
  const key = randomBytes(32);
  let destroyed = false;
  return {
    isAvailable: () => !destroyed,
    encrypt(plain) {
      if (destroyed) throw new Error('ephemeral cipher destroyed');
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, ct]);
    },
    decrypt(blob) {
      if (destroyed) throw new Error('ephemeral cipher destroyed');
      if (!Buffer.isBuffer(blob) || blob.byteLength < 28) throw new Error('corrupt');
      const iv = blob.subarray(0, 12);
      const tag = blob.subarray(12, 28);
      const ct = blob.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      key.fill(0);
    },
  };
}

function parseMinorUnits(decimalStr) {
  const clean = String(decimalStr ?? '').trim();
  const match = /^(-?\d+)(?:\.(\d+))?$/.exec(clean);
  if (!match) return null;
  const neg = match[1].startsWith('-');
  const whole = BigInt(neg ? match[1].slice(1) : match[1]);
  const fracRaw = (match[2] ?? '').slice(0, 4).padEnd(4, '0');
  const units = whole * 10000n + BigInt(fracRaw);
  return neg ? -units : units;
}

function formatMinorUnits(units) {
  const neg = units < 0n;
  const abs = neg ? -units : units;
  const whole = abs / 10000n;
  const frac = String(abs % 10000n).padStart(4, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function computeBalanceDelta(startBalance, endBalance) {
  if (!startBalance?.balances?.length || !endBalance?.balances?.length) return [];
  const startMap = new Map(startBalance.balances.map((b) => [b.currency, b]));
  const deltas = [];
  for (const endItem of endBalance.balances) {
    const startItem = startMap.get(endItem.currency);
    if (!startItem) continue;
    const s = parseMinorUnits(startItem.totalBalance);
    const e = parseMinorUnits(endItem.totalBalance);
    if (s === null || e === null) continue;
    deltas.push({
      currency: endItem.currency,
      startTotal: startItem.totalBalance,
      endTotal: endItem.totalBalance,
      spent: formatMinorUnits(s - e),
    });
  }
  return deltas;
}

export function formatReportTimestamp(date = new Date()) {
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
    '-',
    pad(date.getMilliseconds(), 3),
  ].join('');
}

export function loadLedger(ledgerPath, budget) {
  if (!ledgerPath || !existsSync(ledgerPath)) {
    return {
      version: 1,
      budget,
      totalOutbound: 0,
      byCategory: {},
      initialBalance: undefined,
      latestBalance: undefined,
      balanceDelta: [],
      reportFiles: [],
      batches: [],
    };
  }
  const parsed = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  return {
    version: 1,
    budget: typeof parsed.budget === 'number' && parsed.budget > 0 ? parsed.budget : budget,
    totalOutbound: typeof parsed.totalOutbound === 'number' && parsed.totalOutbound >= 0 ? parsed.totalOutbound : 0,
    byCategory: parsed.byCategory && typeof parsed.byCategory === 'object' ? { ...parsed.byCategory } : {},
    initialBalance: parsed.initialBalance,
    latestBalance: parsed.latestBalance,
    balanceDelta: Array.isArray(parsed.balanceDelta) ? parsed.balanceDelta : [],
    reportFiles: Array.isArray(parsed.reportFiles) ? [...parsed.reportFiles] : [],
    batches: Array.isArray(parsed.batches) ? [...parsed.batches] : [],
  };
}

export function saveLedger(ledgerPath, ledger) {
  const dir = dirname(ledgerPath);
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.live-ledger-${process.pid}-${Date.now()}.tmp`);
  writeFileSync(temp, JSON.stringify(ledger, null, 2), 'utf8');
  renameSync(temp, ledgerPath);
}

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

function isAbortError(err) {
  return (err instanceof Error && (err.name === 'AbortError' || /abort|停止|中断/i.test(err.message)));
}

function addMetric(target, key, value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    target[key] += value;
  }
}

export async function runModel001LiveSuite(options = {}) {
  const apiKey = options.apiKey;
  if (!apiKey) {
    throw new Error('缺少可用 API Key（本脚本绝不输出密钥）。');
  }
  const keySource = options.keySource ?? 'external';
  const cap = options.cap ?? 100;
  if (!Number.isInteger(cap) || cap < 1 || cap > 300) {
    throw new Error('无效 --cap 参数（允许 1..300）。');
  }
  const ledgerPath = options.ledgerPath || '';
  const ledgerBudget = options.budget ?? (ledgerPath ? 300 : cap);
  if (!Number.isInteger(ledgerBudget) || ledgerBudget < 1 || ledgerBudget > 300) {
    throw new Error('无效 --budget 参数（允许 1..300）。');
  }
  const wantStages = options.stages instanceof Set
    ? options.stages
    : new Set(Array.isArray(options.stages) ? options.stages : ['1', '2', '3', '4', '5']);
  const onlyCases = options.onlyCases instanceof Set && options.onlyCases.size > 0 ? options.onlyCases : null;
  const outPath = options.outPath || `build/model-001-live-${formatReportTimestamp()}.json`;
  const quiet = options.quiet === true;
  const log = quiet ? () => {} : (...args) => console.log(...args);
  const logErr = quiet ? () => {} : (...args) => console.error(...args);

  const ledger = ledgerPath ? loadLedger(ledgerPath, ledgerBudget) : null;
  const priorOutbound = ledger ? ledger.totalOutbound : 0;
  const effectiveBudget = ledger ? Math.min(ledger.budget, ledgerBudget) : cap;

  const baseFetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const prevGlobalFetch = globalThis.fetch;
  const calls = [];
  let outboundCount = 0;
  let budgetBlockedError = null;

  function checkBudgetError() {
    if (outboundCount >= cap) {
      return `已达到本批次实测硬上限 ${cap} 次出站请求，拒绝继续外发。`;
    }
    if (ledger && priorOutbound + outboundCount >= effectiveBudget) {
      return `已达到多批次累计实测硬上限 ${effectiveBudget} 次出站请求（历史 ${priorOutbound} + 本批 ${outboundCount}），拒绝继续外发。`;
    }
    return null;
  }

  globalThis.fetch = async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(urlStr);
    if (!parsed.hostname.endsWith('deepseek.com')) {
      throw new Error(`测试期间禁止向非 DeepSeek 域名发请求：${parsed.hostname}`);
    }
    const blocked = checkBudgetError();
    if (blocked) {
      budgetBlockedError = blocked;
      throw new Error(blocked);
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
      aborted: false,
      ms: 0,
    };
    calls.push(entry);
    try {
      const res = await baseFetch(input, init);
      entry.status = res.status;
      entry.ok = res.ok;
      entry.ms = Date.now() - started;
      if (init?.signal && res.ok && res.body) {
        const signal = init.signal;
        const reader = res.body.getReader();
        let finished = false;
        const onAbort = () => {
          if (!finished) entry.aborted = true;
        };
        signal.addEventListener('abort', onAbort, { once: true });
        const tracked = new ReadableStream({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                finished = true;
                signal.removeEventListener('abort', onAbort);
                controller.close();
              } else {
                controller.enqueue(value);
              }
            } catch (err) {
              if (signal.aborted || isAbortError(err)) entry.aborted = true;
              finished = true;
              signal.removeEventListener('abort', onAbort);
              controller.error(err);
            }
          },
          cancel(reason) {
            if (signal.aborted || isAbortError(reason)) entry.aborted = true;
            finished = true;
            signal.removeEventListener('abort', onAbort);
            return reader.cancel(reason);
          },
        });
        return new Response(tracked, { status: res.status, statusText: res.statusText, headers: res.headers });
      }
      return res;
    } catch (err) {
      entry.ms = Date.now() - started;
      entry.aborted = isAbortError(err) || !!init?.signal?.aborted;
      entry.error = err instanceof Error ? err.message : String(err);
      throw err;
    }
  };

  const results = [];
  const failures = [];
  const noop = () => {};
  const usage = {
    reportedPromptTokens: 0,
    reportedTotalTokens: 0,
    reportedCacheHitTokens: 0,
    reportedCacheMissTokens: 0,
    reportedOcrInputTokens: 0,
    reportedOcrOutputTokens: 0,
  };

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
    const preBlocked = checkBudgetError();
    if (preBlocked) {
      const entry = {
        stage,
        name,
        pass: false,
        requests: 0,
        ms: 0,
        error: preBlocked,
        budgetExceeded: true,
      };
      failures.push(entry);
      results.push(entry);
      logErr(`\n[FAIL][S${stage}] ${name} (0 req, 0ms)`, JSON.stringify(entry));
      return undefined;
    }
    const before = outboundCount;
    const started = Date.now();
    budgetBlockedError = null;
    try {
      const detail = await fn();
      checkNoKeyLeak(detail, name);
      const entry = { stage, name, pass: true, requests: outboundCount - before, ms: Date.now() - started, ...detail };
      results.push(entry);
      log(`\n[PASS][S${stage}] ${name} (${entry.requests} req, ${entry.ms}ms)`, JSON.stringify(detail));
      return detail;
    } catch (err) {
      const blocked = budgetBlockedError;
      const msg = blocked ?? (err instanceof Error ? err.message : String(err));
      checkNoKeyLeak(msg, `${name}:error`);
      const entry = {
        stage,
        name,
        pass: false,
        requests: outboundCount - before,
        ms: Date.now() - started,
        error: msg,
        ...(blocked ? { budgetExceeded: true } : {}),
        code: !blocked && err instanceof ModelError ? err.code : undefined,
        status: !blocked && err instanceof ModelError ? err.status : undefined,
      };
      failures.push(entry);
      results.push(entry);
      logErr(`\n[FAIL][S${stage}] ${name} (${entry.requests} req, ${entry.ms}ms)`, JSON.stringify(entry));
      return undefined;
    }
  }

  let startBalance;
  let endBalance;
  let resolvedModels = [];
  const tempDir = mkdtempSync(join(tmpdir(), 'haharness-m001-live-'));
  const cleanupTemp = () => {
    try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  const onSignal = () => {
    cleanupTemp();
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    // === 始终先记录初始模型列表与余额 ===
    await runCase(1, 'account-verify-models-and-balance', async () => {
      const v = await verifyDeepSeekAccount({ apiKey });
      resolvedModels = resolveDeepSeekModels(v.models);
      startBalance = v.balance;
      assert.ok(v.models.length > 0, 'GET /models 应至少返回一个模型');
      assert.ok(resolvedModels.some((m) => m.available), '应至少解析出一个可用产品模型');
      assert.ok(v.balance, 'GET /user/balance 应返回余额结构');
      assert.equal(v.balance.isAvailable, true, '测试账户应处于可用状态');
      assert.ok(v.balance.balances.length > 0, '余额明细不应为空');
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
    // 第一阶段：账户管理、内存临时 AES-256-GCM 加密存储、无效密钥拒绝与 Runtime 切换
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
        const accountFile = join(tempDir, 'account.json');
        const cipher = createEphemeralCipher();
        const foreignCipher = createEphemeralCipher();
        const mgr = new DeepSeekAccountManager({
          filePath: accountFile,
          cipher,
          sources: chatSources,
          readExternal: () => ({ apiKey: '', source: 'none' }),
        });
        try {
          const saved = await mgr.save(apiKey);
          assert.equal(saved.ok, true, '保存有效密钥应成功');
          assert.equal(saved.status.configured, true);
          assert.equal(saved.status.source, 'saved');
          assert.ok(saved.status.availableModels.length > 0);
          assert.ok(!JSON.stringify(saved).includes(apiKey), '状态快照绝不可含明文密钥');
          assert.equal(existsSync(accountFile), true, '临时加密账户文件应已创建');

          // 校验磁盘文件不含明文或可逆 Base64 明文，且换一把临时密钥无法解密
          const diskRaw = readFileSync(accountFile, 'utf8');
          assert.ok(!diskRaw.includes(apiKey), '落盘文件绝不可包含明文密钥');
          assert.ok(!diskRaw.includes(Buffer.from(apiKey, 'utf8').toString('base64')), '落盘文件绝不可包含未加密的 Base64 密钥');
          const diskJson = JSON.parse(diskRaw);
          assert.throws(
            () => foreignCipher.decrypt(Buffer.from(diskJson.encryptedKey, 'base64')),
            '脱离当前进程内存密钥的落盘密文必须不可还原',
          );

          // 使用同一内存临时密钥模拟重启加载，确认持久化闭环
          const reloaded = new DeepSeekAccountManager({
            filePath: accountFile,
            cipher,
            sources: chatSources,
            readExternal: () => ({ apiKey: '', source: 'none' }),
          });
          assert.equal(reloaded.status().configured, true);
          assert.equal(reloaded.status().source, 'saved');

          const refreshed = await mgr.refresh();
          assert.equal(refreshed.configured, true);
          assert.ok((refreshed.balance?.balances?.length ?? 0) > 0, '刷新后应返回非空余额明细');

          const removed = mgr.remove();
          assert.equal(removed.deleted, true);
          assert.equal(removed.status.configured, false);
          assert.equal(existsSync(accountFile), false, '删除密钥后临时文件应立即移除');

          assert.ok(saved.status.masked && !saved.status.masked.includes(apiKey), '脱敏密钥应存在且不含完整明文');
          return {
            savedSource: saved.status.source,
            masked: saved.status.masked,
            modelsCount: saved.status.availableModels.length,
            diskCipherVerified: true,
            reloadedConfigured: true,
            refreshedBalance: refreshed.balance?.balances,
            removedDeleted: removed.deleted,
            removedConfigured: removed.status.configured,
          };
        } finally {
          try { mgr.remove(); } catch { /* ignore */ }
          try { rmSync(accountFile, { force: true }); } catch { /* ignore */ }
          cipher.destroy();
          foreignCipher.destroy();
        }
      });
    }

    // =========================================================================
    // 第二阶段：Flash / Pro 双模型、实际支持思考强度档位、思考工具往返与流式取消
    // =========================================================================
    if (wantStages.has('2')) {
      const core = createRuntime(() => ({ apiKey }));
      const flashOpt = resolvedModels.find((m) => m.id === 'deepseek-flash');
      const proOpt = resolvedModels.find((m) => m.id === 'deepseek-v4-pro');

      const runEffortCheck = async (targetModel, question, effort) => {
        let deltas = 0;
        let thinkingSignals = 0;
        const res = await core.run(generateMessage, {
          model: targetModel,
          reasoningEffort: effort,
          thinking: effort !== 'off',
          messages: [{ role: 'user', content: question }],
          tools: [],
          onDelta: () => { deltas++; },
          onThinking: () => { thinkingSignals++; },
        });
        assert.equal(res.model, targetModel, `服务端返回模型应与请求一致 (${targetModel})`);
        assert.match(res.text, /42/);
        assert.ok(deltas >= 1, '流式响应应至少触发一次增量回调');
        if (effort === 'off') {
          assert.equal(thinkingSignals, 0, '关闭思考时不应收到思考流信号');
        } else {
          assert.ok(thinkingSignals >= 1, `开启思考(${effort})时应收到思考流信号`);
        }
        assert.ok(typeof res.promptTokens === 'number' && res.promptTokens > 0, '应返回正数 promptTokens');
        assert.ok(typeof res.totalTokens === 'number' && res.totalTokens >= res.promptTokens, '应返回合理 totalTokens');
        addMetric(usage, 'reportedPromptTokens', res.promptTokens);
        addMetric(usage, 'reportedTotalTokens', res.totalTokens);
        addMetric(usage, 'reportedCacheHitTokens', res.cacheHitTokens);
        addMetric(usage, 'reportedCacheMissTokens', res.cacheMissTokens);
        return {
          requestedModel: targetModel,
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
      };

      if (flashOpt?.available) {
        for (const effort of flashOpt.efforts) {
          await runCase(2, `flash-effort-${effort}`, () =>
            runEffortCheck('deepseek-flash', '只回复数字：17 加 25 等于几？', effort));
        }
      }

      if (proOpt?.available) {
        for (const effort of proOpt.efforts) {
          await runCase(2, `pro-effort-${effort}`, () =>
            runEffortCheck('deepseek-v4-pro', '只回复数字：19 加 23 等于几？', effort));
        }
      }

      const thinkingEffort = flashOpt?.efforts.includes('low')
        ? 'low'
        : flashOpt?.efforts.find((e) => e !== 'off');
      if (flashOpt?.available && thinkingEffort) {
        await runCase(2, 'thinking-tool-roundtrip', async () => {
          const runtime = assemble([...chatSources, createRuntimeSource(() => ({ apiKey }))]);
          const db = new Conversations(':memory:', () => runtime);
          try {
            const rev = db.notebook().revision;
            db.change(rev, { type: 'save', text: '测试项目代号是银杏918', category: 'project', section: 'memory' });
            const res = await db.ask('s2-think-tool', {
              type: 'send',
              question: '请先查阅我的个人记忆，告诉我测试项目代号是什么。',
              model: 'deepseek-flash',
              thinkingEffort,
              thinking: true,
            }, noop, noop);
            const reply = res.thread.messages.at(-1);
            assert.equal(reply.status, 'complete', reply.error);
            assert.equal(reply.model, 'deepseek-flash');
            assert.equal(reply.thinkingConfirmed, true, 'Flash 思考工具往返应确认思考流');
            assert.match(reply.content, /银杏\s*918/);
            assert.ok((reply.actions?.length ?? 0) >= 1, 'Flash 应实际调用记忆检索/读取工具');
            assert.ok(reply.actions.some((a) => a.status === 'success'), 'Flash 记忆工具应执行成功');
            assert.ok(typeof reply.totalTokens === 'number' && reply.totalTokens > 0, 'Flash 应统计 totalTokens');
            addMetric(usage, 'reportedTotalTokens', reply.totalTokens);

            let proActions = [];
            let proThinkingConfirmed = null;
            let proTotalTokens = null;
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
              assert.equal(proReply.model, 'deepseek-v4-pro');
              assert.equal(proReply.thinkingConfirmed, true, 'Pro 思考工具往返应确认思考流');
              assert.match(proReply.content, /银杏\s*918/);
              assert.ok((proReply.actions?.length ?? 0) >= 1, 'Pro 应实际调用记忆检索/读取工具');
              assert.ok(proReply.actions.some((a) => a.status === 'success'), 'Pro 记忆工具应执行成功');
              assert.ok(typeof proReply.totalTokens === 'number' && proReply.totalTokens > 0, 'Pro 应统计 totalTokens');
              addMetric(usage, 'reportedTotalTokens', proReply.totalTokens);
              proActions = proReply.actions.map((a) => a.title);
              proThinkingConfirmed = proReply.thinkingConfirmed;
              proTotalTokens = proReply.totalTokens;
            }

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
              (err) => err instanceof ModelError || isAbortError(err),
            );
            assert.equal(gotDelta, true, '流式取消测试应先收到增量再触发中止');

            return {
              flashModel: reply.model,
              flashThinkingConfirmed: reply.thinkingConfirmed,
              flashActions: reply.actions.map((a) => a.title),
              flashTotalTokens: reply.totalTokens,
              proThinkingConfirmed,
              proActions,
              proTotalTokens,
              streamAbortedCleanly: gotDelta,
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
            assert.equal(a1.model, 'deepseek-flash');
            assert.match(a1.content, /KITE\s*839/i);
            assert.match(a1.content, /蓝/);
            assert.equal((a1.actions ?? []).some((a) => a.auxiliary === 'DeepSeek Flash'), false, 'Flash 原生识图不应走辅助识图工具');
            assert.ok(typeof a1.totalTokens === 'number' && a1.totalTokens > 0);
            addMetric(usage, 'reportedTotalTokens', a1.totalTokens);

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
            assert.equal(a2.model, 'deepseek-flash');
            assert.match(a2.content, /716/);
            assert.match(a2.content, /绿/);
            assert.ok(typeof a2.totalTokens === 'number' && a2.totalTokens > 0);
            addMetric(usage, 'reportedTotalTokens', a2.totalTokens);

            return {
              cardModel: a1.model,
              cardAnswer: a1.content.slice(0, 80),
              cardTokens: a1.totalTokens,
              pdfModel: a2.model,
              pdfAnswer: a2.content.slice(0, 80),
              pdfTokens: a2.totalTokens,
            };
          } finally {
            db.close();
          }
        });
      }

      await runCase(3, 'vision-inspect-capability-direct', async () => {
        const core = createRuntime(() => ({ apiKey }));
        const res = await core.run(inspectImage, {
          question: '读取图片中的英文和数字，并说明背景颜色。',
          images: [kiteUrl],
        });
        assert.equal(res.model, 'deepseek-flash');
        assert.match(res.text, /KITE\s*839/i);
        assert.match(res.text, /蓝/);
        assert.ok(typeof res.totalTokens === 'number' && res.totalTokens > 0);
        addMetric(usage, 'reportedPromptTokens', res.promptTokens);
        addMetric(usage, 'reportedTotalTokens', res.totalTokens);
        return {
          model: res.model,
          text: res.text.slice(0, 100),
          totalTokens: res.totalTokens,
        };
      });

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
            assert.equal(ans.model, 'deepseek-v4-pro');
            assert.match(ans.content, /KITE\s*839/i);
            assert.match(ans.content, /蓝/);
            assert.ok(typeof ans.totalTokens === 'number' && ans.totalTokens > 0);
            addMetric(usage, 'reportedTotalTokens', ans.totalTokens);
            const actions = (ans.actions ?? []).map((a) => ({
              title: a.title,
              auxiliary: a.auxiliary ?? null,
              status: a.status,
              tokens: a.tokens ?? null,
            }));
            if (!proOpt.supportsImage) {
              assert.ok(
                actions.some((a) => a.auxiliary === 'DeepSeek Flash' && a.status === 'success'),
                '纯文本 Pro 应通过 DeepSeek Flash 辅助识图完成识别',
              );
            }
            return {
              proSupportsImage: proOpt.supportsImage,
              returnedModel: ans.model,
              actions,
              answer: ans.content.slice(0, 100),
              totalTokens: ans.totalTokens,
            };
          } finally {
            db.close();
          }
        });
      }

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
            assert.equal(ans.model, 'deepseek-v4-pro');
            assert.equal(sawApproval, true, '未预授权 assistVision 时应触发辅助识图确认卡');
            assert.match(ans.content, /KITE\s*839/i);
            assert.ok(typeof ans.totalTokens === 'number' && ans.totalTokens > 0);
            addMetric(usage, 'reportedTotalTokens', ans.totalTokens);
            const actions = (ans.actions ?? []).map((a) => ({
              title: a.title,
              auxiliary: a.auxiliary ?? null,
              status: a.status,
              tokens: a.tokens ?? null,
            }));
            assert.ok(
              actions.some((a) => a.auxiliary === 'DeepSeek Flash' && a.status === 'success'),
              '审批通过后应记录 DeepSeek Flash 辅助识图成功动作',
            );
            return {
              sawApproval,
              returnedModel: ans.model,
              actions,
              totalTokens: ans.totalTokens,
            };
          } finally {
            db.close();
          }
        });
      }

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
            assert.equal(taskAns.model, 'deepseek-v4-pro');
            assert.match(taskAns.content, /9:40|09:40/);
            assert.match(taskAns.content, /20/);
            const lastTask = taskAns.run?.tasks?.at(-1);
            assert.ok(lastTask, 'Pro 在 @Task 下应实际创建任务清单');
            const summary = summarizeTask(lastTask);
            assert.ok(summary.total >= 2, `任务清单应至少包含 2 个步骤，实际 ${summary.total}`);
            assert.ok(summary.completed >= 1, `任务清单应实际推进步骤，实际完成 ${summary.completed}/${summary.total}`);
            assert.ok(
              (taskAns.actions ?? []).some((a) => a.title === '管理任务清单' && a.status === 'success'),
              '应记录成功的管理任务清单工具调用',
            );
            assert.ok(typeof taskAns.totalTokens === 'number' && taskAns.totalTokens > 0);
            addMetric(usage, 'reportedTotalTokens', taskAns.totalTokens);

            const memRes = await db.ask('s3-pro-mem', {
              type: 'send',
              question: '请记住，我叫青岚，这是测试虚构称呼。',
              model: 'deepseek-v4-pro',
              thinkingEffort: 'off',
              thinking: false,
            }, noop, noop);
            const memAns = memRes.thread.messages.at(-1);
            assert.equal(memAns.status, 'complete', memAns.error);
            assert.equal(memAns.model, 'deepseek-v4-pro');
            const saved = db.notebook().notes.filter((f) => f.text.includes('青岚'));
            assert.equal(saved.length, 1, `期望保存 1 条称呼记忆，实际 ${saved.length}`);
            assert.ok(typeof memAns.totalTokens === 'number' && memAns.totalTokens > 0);
            addMetric(usage, 'reportedTotalTokens', memAns.totalTokens);

            const followRes = await db.ask('s3-pro-mem-follow', {
              type: 'send',
              question: '我让你怎么称呼我？',
              model: 'deepseek-v4-pro',
              thinkingEffort: 'off',
              thinking: false,
            }, noop, noop);
            const followAns = followRes.thread.messages.at(-1);
            assert.equal(followAns.status, 'complete', followAns.error);
            assert.equal(followAns.model, 'deepseek-v4-pro');
            assert.match(followAns.content, /青岚/);
            assert.equal(followAns.actions?.length ?? 0, 0, '已保存的基础记忆称呼在新会话应零工具直接回答');
            assert.ok(typeof followAns.totalTokens === 'number' && followAns.totalTokens > 0);
            addMetric(usage, 'reportedTotalTokens', followAns.totalTokens);

            return {
              taskStatus: lastTask.status,
              taskProgress: summary.label,
              taskCompleted: summary.completed,
              taskActive: summary.active,
              taskTotal: summary.total,
              taskUnresolved: summary.unresolved,
              taskActions: (taskAns.actions ?? []).map((a) => a.title),
              taskTokens: taskAns.totalTokens,
              memSavedCount: saved.length,
              memTokens: memAns.totalTokens,
              followAnswer: followAns.content.slice(0, 60),
              followActions: followAns.actions?.length ?? 0,
              followTokens: followAns.totalTokens,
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

      await runCase(4, 'standalone-web-search-and-fetch', async () => {
        const searchRes = await core.run(lookupWeb, { kind: 'search', text: 'SQLite WAL mode official documentation' });
        assert.equal(searchRes.mode, 'search');
        assert.ok(searchRes.pages.length > 0, '独立 Search 应返回至少一条公开来源');
        assert.ok(searchRes.pages.every((p) => /^https?:\/\//.test(p.url)), '搜索来源 URL 应为公开 HTTP/HTTPS');
        const fetchedCandidateUrl = searchRes.pages.find((s) => s.url.includes('sqlite.org'))?.url ?? searchRes.pages[0].url;
        const fetchRes = await core.run(lookupWeb, { kind: 'read', text: fetchedCandidateUrl });
        assert.equal(fetchRes.mode, 'fetch');
        assert.ok(fetchRes.text.length > 50, '独立 Fetch 应返回有效正文');
        assert.ok(fetchRes.pages.length === 1 && fetchRes.pages[0].title.length > 0, '独立 Fetch 应返回来源标题');
        return {
          searchCount: searchRes.pages.length,
          firstUrls: searchRes.pages.slice(0, 3).map((s) => s.url),
          fetchedUrl: fetchedCandidateUrl,
          fetchedChars: fetchRes.text.length,
          fetchedTitle: fetchRes.pages[0].title,
        };
      });

      await runCase(4, 'standalone-image-search-text-and-image', async () => {
        const textImg = await core.run(searchImages, {
          kind: 'text_to_image',
          query: 'SQLite database architecture diagram',
          count: 3,
        });
        assert.ok(textImg.results.length > 0, '以文搜图应返回公开图片元数据');
        assert.ok(textImg.results.every((h) => /^https?:\/\//.test(h.pageUrl)), '以文搜图命中必须含合法 pageUrl');

        const kiteSeg = (await parseDocument('kite.png', Uint8Array.from(card())))[0];
        const imgImg = await runHostImageSearch(core, {
          confirmed: true,
          imageDataUrl: kiteSeg.imageUrl,
          count: 3,
        });
        assert.ok(imgImg.results.length > 0, '以图搜图应返回至少一条公开结果');
        assert.ok(imgImg.results.every((h) => /^https?:\/\//.test(h.pageUrl)), '以图搜图命中必须含合法 pageUrl');
        return {
          textToImageCount: textImg.results.length,
          sampleHit: {
            title: textImg.results[0].title,
            siteName: textImg.results[0].siteName ?? null,
            pageUrl: textImg.results[0].pageUrl,
            hasImageUrl: !!textImg.results[0].imageUrl,
          },
          imageToImageCount: imgImg.results.length,
          sampleReversePageUrl: imgImg.results[0].pageUrl,
        };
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
        assert.equal(ocrText.pages[0].status, 'ok');
        assert.equal(ocrText.pages[0].finishReason, 'stop');
        assert.match(ocrText.pages[0].text, /7429/);
        assert.ok(typeof ocrText.inputTokens === 'number' && ocrText.inputTokens > 0);
        assert.ok(typeof ocrText.outputTokens === 'number' && ocrText.outputTokens > 0);
        addMetric(usage, 'reportedOcrInputTokens', ocrText.inputTokens);
        addMetric(usage, 'reportedOcrOutputTokens', ocrText.outputTokens);

        const ocrLayout = await runHostOcr(core, {
          confirmed: true,
          title: 'ocr-card.png',
          purpose: 'rich_layout_recognition',
          pages: [{ location: '第 1 页', imageUrl: textCardSeg.imageUrl }],
        });
        assert.equal(ocrLayout.complete, true, JSON.stringify(ocrLayout));
        assert.equal(ocrLayout.pages[0].status, 'ok');
        assert.equal(ocrLayout.pages[0].finishReason, 'stop');
        assert.match(ocrLayout.pages[0].text, /7429/);
        addMetric(usage, 'reportedOcrInputTokens', ocrLayout.inputTokens);
        addMetric(usage, 'reportedOcrOutputTokens', ocrLayout.outputTokens);

        return {
          textOcr: {
            status: ocrText.pages[0].status,
            text: ocrText.pages[0].text,
            finishReason: ocrText.pages[0].finishReason,
            inputTokens: ocrText.inputTokens,
            outputTokens: ocrText.outputTokens,
          },
          layoutOcr: {
            status: ocrLayout.pages[0].status,
            text: ocrLayout.pages[0].text,
            finishReason: ocrLayout.pages[0].finishReason,
            inputTokens: ocrLayout.inputTokens ?? null,
            outputTokens: ocrLayout.outputTokens ?? null,
          },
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
        assert.ok(multiOcr.pages.every((p) => p.status === 'ok' && p.finishReason === 'stop'));
        assert.match(multiOcr.pages[0].text, /ALPHA/i);
        assert.match(multiOcr.pages[1].text, /BETA/i);
        assert.ok(typeof multiOcr.inputTokens === 'number' && multiOcr.inputTokens > 0);
        assert.ok(typeof multiOcr.outputTokens === 'number' && multiOcr.outputTokens > 0);
        addMetric(usage, 'reportedOcrInputTokens', multiOcr.inputTokens);
        addMetric(usage, 'reportedOcrOutputTokens', multiOcr.outputTokens);
        return {
          okCount: multiOcr.okCount,
          page1: multiOcr.pages[0].text,
          page2: multiOcr.pages[1].text,
          inputTokens: multiOcr.inputTokens,
          outputTokens: multiOcr.outputTokens,
        };
      });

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
          assert.equal(ans.model, 'deepseek-flash');
          assert.match(ans.content, /Write-Ahead\s*Log/i);
          const webToolCalls = calls.filter((c) => c.category.startsWith('tool:web_')).length - beforeTools;
          assert.ok(webToolCalls >= 1, '应实际调用独立 Search/Fetch 接口');
          assert.ok((ans.pages?.length ?? 0) >= 1, '回答元数据 pages 应记录真实网页来源');
          const actions = (ans.actions ?? []).map((a) => ({
            title: a.title,
            auxiliary: a.auxiliary ?? null,
            status: a.status,
          }));
          assert.ok(
            actions.some((a) => (a.auxiliary === 'DeepSeek Search' || a.auxiliary === 'DeepSeek Fetch') && a.status === 'success'),
            '应记录独立联网工具调用动作',
          );
          assert.ok(typeof ans.totalTokens === 'number' && ans.totalTokens > 0);
          addMetric(usage, 'reportedTotalTokens', ans.totalTokens);
          return {
            webToolCalls,
            pagesCount: ans.pages.length,
            pages: ans.pages.slice(0, 3),
            actions,
            totalTokens: ans.totalTokens,
            answer: ans.content.slice(0, 120),
          };
        } finally {
          db.close();
        }
      });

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
          assert.equal(ans.model, 'deepseek-v4-pro');
          assert.ok(ans.content.trim().length > 20, 'Pro 联网回答不应为空');
          const webFetchDelta = calls.filter((c) => c.category === 'tool:web_fetch').length - beforeFetch;
          const webSearchDelta = calls.filter((c) => c.category === 'tool:web_search').length - beforeSearch;
          const extraFlashDelta = calls.filter((c) => c.category === 'chat:deepseek-flash').length - beforeFlashChat;
          assert.equal(extraFlashDelta, 0, 'Pro 联网检索与抓取绝不得触发额外 Flash 搜索推理');
          assert.ok(webFetchDelta + webSearchDelta >= 1, '应实际调用独立 Search/Fetch 接口');
          assert.ok((ans.pages?.length ?? 0) >= 1, '回答元数据应记录网页来源 pages');
          assert.ok(typeof ans.totalTokens === 'number' && ans.totalTokens > 0);
          addMetric(usage, 'reportedTotalTokens', ans.totalTokens);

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
          assert.equal(imgAns.model, 'deepseek-flash');
          const imgSearchDelta = calls.filter((c) => c.category === 'tool:image_search:text_to_image').length - beforeImgSearch;
          assert.ok(imgSearchDelta >= 1, 'Agent 联网以文搜图应实际调用 POST /v1/tools/search(text_to_image)');
          assert.ok(
            (imgAns.actions ?? []).some((a) => a.title === '以文搜图' && a.status === 'success'),
            '应记录成功的以文搜图工具调用',
          );
          assert.ok(typeof imgAns.totalTokens === 'number' && imgAns.totalTokens > 0);
          addMetric(usage, 'reportedTotalTokens', imgAns.totalTokens);

          return {
            proWebSearchCalls: webSearchDelta,
            proWebFetchCalls: webFetchDelta,
            extraFlashCalls: extraFlashDelta,
            proPagesCount: ans.pages.length,
            proActions: (ans.actions ?? []).map((a) => a.title),
            proTokens: ans.totalTokens,
            agentImgSearchCalls: imgSearchDelta,
            agentImgActions: (imgAns.actions ?? []).map((a) => a.title),
            agentImgTokens: imgAns.totalTokens,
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
        assert.equal(Buffer.from(wavOut.audio.subarray(0, 4)).toString('ascii'), 'RIFF');
        assert.equal(Buffer.from(wavOut.audio.subarray(8, 12)).toString('ascii'), 'WAVE');

        const pcmOut = await runHostTts(core, {
          confirmed: true,
          text: '测试男声输出。',
          voiceId: 'tide',
          format: 'pcm',
        });
        assert.equal(pcmOut.format, 'pcm');
        assert.ok(pcmOut.audio.byteLength > 500 && pcmOut.audio.byteLength % 2 === 0, 'TTS PCM 应返回有效偶数长度音频字节');

        const asrOut = await runHostAsr(core, {
          confirmed: true,
          fileName: 'tts-roundtrip.wav',
          mimeType: 'audio/wav',
          bytes: wavOut.audio,
        });
        assert.match(asrOut.text, /星河|305|三零五/, `ASR 转写应识别出目标关键词，实际：${asrOut.text}`);
        assert.ok(!/HIDDEN-COMMENT|HIDDEN-REF|HIDDEN-FOOTNOTE/i.test(asrOut.text), '转写结果不得包含隐藏内容');
        assert.ok(typeof asrOut.durationMs === 'number' && asrOut.durationMs > 0, 'ASR 应返回正数音频时长');

        return {
          stellaWavBytes: wavOut.audio.byteLength,
          tidePcmBytes: pcmOut.audio.byteLength,
          asrText: asrOut.text,
          asrDurationMs: asrOut.durationMs,
          asrRequestId: asrOut.requestId ?? null,
        };
      });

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
        assert.ok(typeof r1.totalTokens === 'number' && r1.totalTokens > 0);
        addMetric(usage, 'reportedPromptTokens', r1.promptTokens);
        addMetric(usage, 'reportedTotalTokens', r1.totalTokens);

        const r2 = await core.run(generateMessage, {
          model: 'deepseek-flash',
          responseFormat: 'json_object',
          reasoningEffort: 'off',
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
        assert.ok(typeof r2.totalTokens === 'number' && r2.totalTokens > 0);
        addMetric(usage, 'reportedPromptTokens', r2.promptTokens);
        addMetric(usage, 'reportedTotalTokens', r2.totalTokens);
        return {
          generateTextObj: obj1,
          generateTextTokens: r1.totalTokens,
          generateMessageObj: obj2,
          generateMessageTokens: r2.totalTokens,
        };
      });

      await runCase(5, 'beta-prefix-completion-live', async () => {
        const prefix = '```python\n';
        const rNonStream = await core.run(generateText, {
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '请用 Python 写一个名为 add(a, b) 返回两数之和的简短函数。' }],
          prefixCompletion: { prefix, stop: ['```'] },
        });
        assert.ok(rNonStream.text.trim().length > 0);
        assert.ok(!rNonStream.text.startsWith(prefix), '整段续写正文不应重复前缀');
        assert.match(rNonStream.text, /def\s+add\b/);
        assert.match(rNonStream.text, /\breturn\b/);
        assert.ok(typeof rNonStream.totalTokens === 'number' && rNonStream.totalTokens > 0);
        addMetric(usage, 'reportedPromptTokens', rNonStream.promptTokens);
        addMetric(usage, 'reportedTotalTokens', rNonStream.totalTokens);

        let streamed = '';
        const rStream = await core.run(generateMessage, {
          model: 'deepseek-flash',
          reasoningEffort: 'off',
          thinking: false,
          tools: [],
          messages: [{ role: 'user', content: '请用 Python 写一个名为 mul(a, b) 返回两数之积的简短函数。' }],
          prefixCompletion: { prefix, stop: ['```'] },
          onDelta: (d) => { streamed += d; },
        });
        assert.ok(rStream.text.trim().length > 0);
        assert.ok(!rStream.text.startsWith(prefix), '流式续写正文不应重复前缀');
        assert.equal(streamed, rStream.text);
        assert.match(rStream.text, /def\s+mul\b/);
        assert.match(rStream.text, /\breturn\b/);
        assert.ok(typeof rStream.totalTokens === 'number' && rStream.totalTokens > 0);
        addMetric(usage, 'reportedPromptTokens', rStream.promptTokens);
        addMetric(usage, 'reportedTotalTokens', rStream.totalTokens);

        return {
          nonStreamContinuation: rNonStream.text.trim().slice(0, 80),
          nonStreamTokens: rNonStream.totalTokens,
          streamContinuation: rStream.text.trim().slice(0, 80),
          streamTokens: rStream.totalTokens,
        };
      });

      await runCase(5, 'kv-cache-stats-live', async () => {
        const longFictionalGuide = Array.from(
          { length: 70 },
          (_, i) => `条目 ${String(i + 1).padStart(2, '0')}：虚构测试站点「青松站-${i + 1}」位于模拟网格 (${i + 10}, ${i + 20})，标准巡检周期为每 ${i % 5 + 1} 天一次，记录代号 SIM-${1000 + i}。`,
        ).join('\n');
        const r1 = await core.run(generateMessage, {
          model: 'deepseek-flash',
          reasoningEffort: 'off',
          thinking: false,
          tools: [],
          messages: [
            { role: 'system', content: '以下是虚构测试手册：\n' + longFictionalGuide },
            { role: 'user', content: '青松站-10 的记录代号是什么？只答代号。' },
          ],
        });
        const r2 = await core.run(generateMessage, {
          model: 'deepseek-flash',
          reasoningEffort: 'off',
          thinking: false,
          tools: [],
          messages: [
            { role: 'system', content: '以下是虚构测试手册：\n' + longFictionalGuide },
            { role: 'user', content: '青松站-20 的记录代号是什么？只答代号。' },
          ],
        });
        assert.match(r1.text, /SIM-1009/);
        assert.match(r2.text, /SIM-1019/);
        assert.ok(typeof r1.promptTokens === 'number' && r1.promptTokens > 0);
        assert.ok(typeof r2.promptTokens === 'number' && r2.promptTokens > 0);
        assert.ok(typeof r1.cacheHitTokens === 'number' && typeof r1.cacheMissTokens === 'number', '第一轮应返回 KV Cache 统计字段');
        assert.ok(typeof r2.cacheHitTokens === 'number' && typeof r2.cacheMissTokens === 'number', '第二轮应返回 KV Cache 统计字段');
        assert.ok(r2.cacheHitTokens > 0, `共享长前缀第二轮应观测到 KV Cache 命中，实际 hit=${r2.cacheHitTokens}`);
        assert.ok(
          r2.cacheHitTokens + r2.cacheMissTokens <= r2.promptTokens && r2.totalTokens >= r2.promptTokens,
          'KV Cache 命中与未命中不得超过 promptTokens 或重复计入 totalTokens',
        );
        addMetric(usage, 'reportedPromptTokens', r1.promptTokens);
        addMetric(usage, 'reportedTotalTokens', r1.totalTokens);
        addMetric(usage, 'reportedCacheHitTokens', r1.cacheHitTokens);
        addMetric(usage, 'reportedCacheMissTokens', r1.cacheMissTokens);
        addMetric(usage, 'reportedPromptTokens', r2.promptTokens);
        addMetric(usage, 'reportedTotalTokens', r2.totalTokens);
        addMetric(usage, 'reportedCacheHitTokens', r2.cacheHitTokens);
        addMetric(usage, 'reportedCacheMissTokens', r2.cacheMissTokens);

        return {
          round1: { prompt: r1.promptTokens, total: r1.totalTokens, hit: r1.cacheHitTokens, miss: r1.cacheMissTokens },
          round2: { prompt: r2.promptTokens, total: r2.totalTokens, hit: r2.cacheHitTokens, miss: r2.cacheMissTokens },
        };
      });
    }

    // 记录结束余额（若单批与累计额度均允许）
    if (outboundCount < cap && (!ledger || priorOutbound + outboundCount < effectiveBudget)) {
      try {
        endBalance = await getDeepSeekBalance({ apiKey });
      } catch { /* ignore */ }
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    globalThis.fetch = prevGlobalFetch;
    cleanupTemp();
  }

  const byCategory = {};
  for (const c of calls) {
    byCategory[c.category] = (byCategory[c.category] ?? 0) + 1;
  }

  const usageSummary = {
    ...usage,
    failedHttpCalls: calls.filter((c) => c.status >= 400).length,
    abortedCalls: calls.filter((c) => c.aborted).length,
  };
  const balanceDelta = computeBalanceDelta(startBalance, endBalance);

  let ledgerSummary;
  if (ledger && ledgerPath) {
    ledger.budget = effectiveBudget;
    ledger.totalOutbound += outboundCount;
    for (const [cat, count] of Object.entries(byCategory)) {
      ledger.byCategory[cat] = (ledger.byCategory[cat] ?? 0) + count;
    }
    if (!ledger.initialBalance && startBalance) ledger.initialBalance = startBalance;
    if (endBalance ?? startBalance) ledger.latestBalance = endBalance ?? startBalance;
    ledger.balanceDelta = computeBalanceDelta(ledger.initialBalance, ledger.latestBalance);
    ledger.reportFiles.push(outPath);
    ledger.batches.push({
      generatedAt: new Date().toISOString(),
      stages: [...wantStages],
      onlyCases: onlyCases ? [...onlyCases] : null,
      outboundCount,
      passed: results.filter((r) => r.pass).length,
      failed: failures.length,
      byCategory,
      reportFile: outPath,
    });
    saveLedger(ledgerPath, ledger);
    ledgerSummary = {
      ledgerFile: ledgerPath,
      budget: ledger.budget,
      priorOutbound,
      batchOutbound: outboundCount,
      cumulativeOutbound: ledger.totalOutbound,
      remainingBudget: Math.max(0, ledger.budget - ledger.totalOutbound),
      batchCount: ledger.batches.length,
      cumulativeByCategory: ledger.byCategory,
      cumulativeBalanceDelta: ledger.balanceDelta,
    };
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    stages: [...wantStages],
    cap,
    outboundCount,
    passed: results.filter((r) => r.pass).length,
    failed: failures.length,
    budgetExceeded: failures.some((f) => f.budgetExceeded),
    byCategory,
    usage: usageSummary,
    startBalance,
    endBalance,
    balanceDelta,
    ...(ledgerSummary && { ledger: ledgerSummary }),
    results,
    calls,
  };

  checkNoKeyLeak(summary, 'report-summary');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(summary, null, 2), 'utf8');
  log('\n=== MODEL-001 LIVE SUMMARY ===');
  log(JSON.stringify({
    outboundCount: summary.outboundCount,
    cap: summary.cap,
    passed: summary.passed,
    failed: summary.failed,
    byCategory: summary.byCategory,
    usage: summary.usage,
    startBalance: summary.startBalance,
    endBalance: summary.endBalance,
    balanceDelta: summary.balanceDelta,
    ...(ledgerSummary && { ledger: ledgerSummary }),
    reportFile: outPath,
  }, null, 2));

  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== '--live') {
    throw new Error('真实 DeepSeek API 联调需要显式传入 --live，且必须已获得当轮费用授权。');
  }
  const capArg = Number(process.argv.find((a) => a.startsWith('--cap='))?.slice(6) || 100);
  const budgetArgRaw = process.argv.find((a) => a.startsWith('--budget='))?.slice(9);
  const budgetArg = budgetArgRaw ? Number(budgetArgRaw) : undefined;
  const stageArg = process.argv.find((a) => a.startsWith('--stage='))?.slice(8) || 'all';
  const wantStages = stageArg === 'all'
    ? new Set(['1', '2', '3', '4', '5'])
    : new Set(stageArg.split(',').map((s) => s.trim()).filter(Boolean));
  const onlyArg = process.argv.find((a) => a.startsWith('--only='))?.slice(7) || '';
  const onlyCases = onlyArg ? new Set(onlyArg.split(',').map((s) => s.trim()).filter(Boolean)) : null;
  const outPath = process.argv.find((a) => a.startsWith('--out='))?.slice(6) || `build/model-001-live-${formatReportTimestamp()}.json`;
  const ledgerPath = process.argv.find((a) => a.startsWith('--ledger='))?.slice(9) || '';

  const external = readExternalConfig();
  if (!external.apiKey) {
    throw new Error('未在环境变量 DEEPSEEK_API_KEY 或 Haharness/.env 中检测到可用密钥（本脚本不输出密钥）。');
  }

  const summary = await runModel001LiveSuite({
    apiKey: external.apiKey,
    keySource: external.source,
    cap: capArg,
    budget: budgetArg,
    stages: wantStages,
    onlyCases,
    outPath,
    ledgerPath,
  });

  if (summary.failed > 0) {
    process.exitCode = 1;
  }
}
