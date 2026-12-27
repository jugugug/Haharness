import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assemble } from '@haharness/hacore';
import { installContext } from '@haharness/context';
import { boundedLoop, runLoop } from '@haharness/loop';
import { sqliteMemory } from '@haharness/memory';
import { deepSeekModels, generateMessage, lookupWeb, ModelError, type MessageInput } from '@haharness/model';
import { Conversations, DeepSeekAccountManager, chatSources, type SafeCipher } from '@haharness/chat/conversations';

const noop = () => {};

function desktopCounter() {
  return {
    estimated: true,
    count: ({ parts }: { parts: readonly string[] }) =>
      parts.reduce((n, text) => n + 10 + Math.ceil(Buffer.byteLength(text) / 2), 0),
  };
}

test('同一会话可在 Flash 与 Pro 及四档思考强度间切换，不清空历史且思考不授予联网', async (t) => {
  const seen: MessageInput[] = [];
  const runtime = assemble([...chatSources, {
    id: 'mock',
    install(api) {
      installContext(api, desktopCounter());
      api.register(runLoop, boundedLoop);
      api.register(lookupWeb, () => { throw new Error('不应触发联网'); });
      api.register(generateMessage, (input) => {
        seen.push(input);
        if (input.reasoningEffort && input.reasoningEffort !== 'off') input.onThinking?.();
        return { model: input.model ?? 'deepseek-flash', text: `回复:${input.model}:${input.reasoningEffort ?? 'none'}` };
      });
    },
  }]);
  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());

  const r1 = await db.ask('s1', { type: 'send', question: '第一问：只记代号 A1', model: 'deepseek-flash', thinkingEffort: 'off' }, noop, noop);
  const a1 = r1.thread.messages.at(-1)!;
  assert.equal(a1.requestedModel, 'deepseek-flash');
  assert.equal(a1.model, 'deepseek-flash');
  assert.equal(a1.thinkingEffort, 'off');
  assert.equal(a1.thinking, undefined);
  assert.equal(a1.thinkingConfirmed, undefined);
  assert.match(seen[0]!.messages[0]!.content, /当前底层模型 deepseek-flash/);

  const r2 = await db.ask('s1', { type: 'send', question: '第二问：深入分析', model: 'deepseek-v4-pro', thinkingEffort: 'max' }, noop, noop);
  const a2 = r2.thread.messages.at(-1)!;
  assert.equal(r2.thread.messages.length, 4);
  assert.equal(a2.requestedModel, 'deepseek-v4-pro');
  assert.equal(a2.model, 'deepseek-v4-pro');
  assert.equal(a2.thinkingEffort, 'max');
  assert.equal(a2.thinking, true);
  assert.equal(a2.thinkingConfirmed, true);
  assert.equal(seen[1]!.model, 'deepseek-v4-pro');
  assert.equal(seen[1]!.reasoningEffort, 'max');
  assert.match(seen[1]!.messages[0]!.content, /当前底层模型 deepseek-v4-pro/);
  assert.ok(seen[1]!.messages.some((m) => m.content.includes('代号 A1')));
  // 思考强度绝不授予联网工具
  assert.equal(seen[1]!.tools.some((tool) => tool.id === 'web.search'), false);
});

test('A 会话运行中切换 B 会话模型与思考强度严格隔离；A 的追加与自动恢复沿用 A 原配置', async (t) => {
  const seen: { model?: string | undefined; effort?: string | undefined; text: string }[] = [];
  const startedA = Promise.withResolvers<void>();
  let aCalls = 0;

  const runtime = assemble([...chatSources, {
    id: 'mock',
    install(api) {
      installContext(api, desktopCounter());
      api.register(runLoop, boundedLoop);
      api.register(generateMessage, async (input) => {
        const text = input.messages.at(-1)!.content;
        seen.push({ model: input.model, effort: input.reasoningEffort, text });
        if (text.includes('会话A初始')) {
          aCalls++;
          if (aCalls === 1) {
            startedA.resolve();
            return new Promise<never>((_, reject) =>
              input.signal!.addEventListener('abort', () => reject(input.signal!.reason), { once: true }));
          }
          if (aCalls === 2) {
            throw new ModelError('模拟超时触发自动恢复', 'MODEL_TIMEOUT');
          }
          return { model: input.model!, text: 'A最终回复' };
        }
        return { model: input.model!, text: 'B回复' };
      });
    },
  }]);
  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());

  let runA = '';
  const jobA = db.ask('thread-a', {
    type: 'send', question: '会话A初始', model: 'deepseek-flash', thinkingEffort: 'low',
  }, (thread) => { runA = thread.messages.at(-1)!.run!.id; }, noop);
  await startedA.promise;

  // B 会话独立使用 Pro + max
  const resB = await db.ask('thread-b', {
    type: 'send', question: '会话B问题', model: 'deepseek-v4-pro', thinkingEffort: 'max',
  }, noop, noop);
  assert.equal(resB.thread.messages.at(-1)?.model, 'deepseek-v4-pro');
  assert.equal(resB.thread.messages.at(-1)?.thinkingEffort, 'max');

  // 给 A 会话提交追加修订 -> 经历修订 + 超时自动恢复，全程保持 Flash + low
  db.control('thread-a', runA, { type: 'supplement', text: 'A追加条件' });
  const resA = await jobA;
  assert.equal(resA.thread.messages.at(-1)?.status, 'complete');
  const aReqs = seen.filter((item) => item.text.includes('会话A初始'));
  assert.equal(aReqs.length, 3);
  assert.ok(aReqs.every((r) => r.model === 'deepseek-flash' && r.effort === 'low'));
  const bReqs = seen.filter((item) => item.text.includes('会话B问题'));
  assert.deepEqual(bReqs.map((r) => [r.model, r.effort]), [['deepseek-v4-pro', 'max']]);
});

test('旧记录无模型字段按 Flash 兼容、不补造旧思考强度；模型不可用时拒发而不静默替换', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'haharness-legacy-model-'));
  const dbPath = join(dir, 'chats.sqlite');
  let db: Conversations | undefined;
  t.after(() => {
    db?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const seen: MessageInput[] = [];
  let allowPro = true;
  const runtime = assemble([...chatSources, {
    id: 'mock',
    install(api) {
      installContext(api, desktopCounter());
      api.register(runLoop, boundedLoop);
      api.register(generateMessage, (input) => {
        seen.push(input);
        return { model: input.model ?? 'deepseek-flash', text: '新回复' };
      });
    },
  }]);

  db = new Conversations(dbPath, () => runtime, 'search', {
    checkModel: (id) => (id === 'deepseek-v4-pro' && !allowPro)
      ? { ok: false, reason: 'DeepSeek Pro 当前不可用，请重新选择' }
      : { ok: true },
  });

  // 先建立一条普通会话并手工写入旧版无 requestedModel / 无 thinkingEffort 但 thinking=true 的记录
  await db.ask('legacy', { type: 'send', question: '旧提问' }, noop, noop);
  db.close();
  const raw = new DatabaseSync(dbPath);
  const store = sqliteMemory(raw, 'chat');
  const rows = store.query({ scope: 'legacy', kind: 'message' });
  const legacyReply = rows.find((r) => r.metadata?.role === 'assistant')!;
  const meta = { ...(legacyReply.metadata ?? {}) };
  delete meta.requestedModel;
  delete meta.model;
  delete meta.thinkingEffort;
  meta.thinking = true;
  store.change([{ put: { ...legacyReply, metadata: meta }, at: legacyReply.updated }]);
  raw.close();

  db = new Conversations(dbPath, () => runtime, 'search', {
    checkModel: (id) => (id === 'deepseek-v4-pro' && !allowPro)
      ? { ok: false, reason: 'DeepSeek Pro 当前不可用，请重新选择' }
      : { ok: true },
  });
  const legacyUserId = db.list().find((th) => th.id === 'legacy')!.messages[0]!.id;
  seen.length = 0;

  // 重新生成旧记录：按 Flash 兼容，保留旧版 thinking=true，绝不补造 reasoningEffort
  const regen = await db.ask('legacy', { type: 'regenerate', target: legacyUserId }, noop, noop);
  assert.equal(seen[0]?.model, 'deepseek-flash');
  assert.equal(seen[0]?.thinking, true);
  assert.equal(seen[0]?.reasoningEffort, undefined);
  assert.equal(regen.thread.messages.at(-1)?.thinkingEffort, undefined);

  // 先用 Pro 发送成功，再把 Pro 标记为不可用 -> 新发、重生成均明确拒发且不静默替换成 Flash
  const proRes = await db.ask('pro-thread', { type: 'send', question: '用 Pro 提问', model: 'deepseek-v4-pro' }, noop, noop);
  const proUserId = proRes.thread.messages[0]!.id;
  allowPro = false;
  const countBefore = seen.length;
  await assert.rejects(
    db.ask('pro-thread', { type: 'send', question: '再发 Pro', model: 'deepseek-v4-pro' }, noop, noop),
    /不可用/,
  );
  await assert.rejects(
    db.ask('pro-thread', { type: 'regenerate', target: proUserId }, noop, noop),
    /不可用/,
  );
  assert.equal(seen.length, countBefore);
});

test('Flash 与 Pro 的应用预算与实测校准系数互相隔离，不串用校准', async (t) => {
  const runtime = assemble([...chatSources, {
    id: 'mock',
    install(api) {
      installContext(api, desktopCounter());
      api.register(runLoop, boundedLoop);
      api.register(generateMessage, (input) => ({
        model: input.model!,
        text: '答复',
        // 故意返回远高于估算的实测 promptTokens，拉高当前模型校准系数
        promptTokens: input.model === 'deepseek-flash' ? 12_000 : 1_000,
      }));
    },
  }]);
  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());

  const t1 = await db.ask('cal', { type: 'send', question: '第一轮 Flash', model: 'deepseek-flash' }, noop, noop);
  assert.equal(t1.thread.messages.at(-1)?.context?.available, 32768 - 4096);

  // 第二轮切换到 Pro：必须采用 Pro 独立预算（65536 - 8192）与初始校准 1.0，不能借用 Flash 的高校准
  const t2 = await db.ask('cal', { type: 'send', question: '第二轮 Pro', model: 'deepseek-v4-pro' }, noop, noop);
  const ctx2 = t2.thread.messages.at(-1)?.context!;
  assert.equal(ctx2.available, 65536 - 8192);
  assert.equal(ctx2.factor, 1);

  // 第三轮切回 Flash：只沿用第一轮 Flash 自身的实测校准（> 1.1）
  const t3 = await db.ask('cal', { type: 'send', question: '第三轮回 Flash', model: 'deepseek-flash' }, noop, noop);
  const ctx3 = t3.thread.messages.at(-1)?.context!;
  assert.equal(ctx3.available, 32768 - 4096);
  assert.ok(ctx3.factor > 1.1, `Flash 应沿用自身校准，实际 ${ctx3.factor}`);
});

// TD-004 专项回归：在 Flash 与 Pro 两种模型预算下分别覆盖：
// 1) 完整回执与早期摘录共存（不提前省略）
// 2) 回执挤占摘录时缩减回执保留调用配对与有效摘录（修复原 CONTEXT_OVERFLOW）
// 3) 最小必要内容仍超限时明确报 CONTEXT_OVERFLOW
for (const model of [deepSeekModels.flash, deepSeekModels.pro]) {
  test(`TD-004（${model}）：普通多轮工具回执与历史摘录共存、缩减回执保留摘录、超限明确报错`, async () => {
    const isPro = model === deepSeekModels.pro;

    // 独立构造：可精确控制参考会话的 1,450 字回答、首轮 800 字回答以及最终长提问
    const runCase = async (questionChars: number) => {
      const captured: MessageInput[] = [];
      let phase: 'seed-ref' | 'seed-t1' | 'test' = 'seed-ref';
      const rt = assemble([...chatSources, {
        id: 'td004-case',
        install(api) {
          installContext(api, desktopCounter());
          api.register(runLoop, boundedLoop);
          api.register(generateMessage, (input) => {
            if (phase === 'seed-ref') {
              return { model, text: '参考正文核心标记_TD004_END：' + '汉'.repeat(1440) };
            }
            if (phase === 'seed-t1') {
              return { model, text: '首轮回答内容：' + '答'.repeat(790) };
            }
            captured.push(input);
            const last = input.messages.at(-1)!;
            if (last.role === 'user') {
              return {
                model,
                text: '',
                toolCalls: [{ id: 's1', name: 'history.search', arguments: JSON.stringify({ query: 'TOPIC' }) }],
              };
            }
            if (last.role === 'tool' && last.callId === 's1') {
              const ref = JSON.parse(last.content).data.items[0].ref;
              return {
                model,
                text: '',
                toolCalls: [{ id: 'r1', name: 'history.read', arguments: JSON.stringify({ ref }) }],
              };
            }
            return { model, text: '已核对完成' };
          });
        },
      }]);
      const db = new Conversations(':memory:', () => rt);
      try {
        db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });
        await db.ask('ref-thread', { type: 'send', question: 'TOPIC 历史参考记录', model }, noop, noop);
        phase = 'seed-t1';
        await db.ask('cur-thread', {
          type: 'send',
          question: '必须决定采用方案甲，因为边界稳定，下一步核对待办：' + '问'.repeat(320),
          model,
        }, noop, noop);
        phase = 'test';
        const res = await db.ask('cur-thread', {
          type: 'send',
          question: '请查阅 TOPIC 资料：' + '字'.repeat(questionChars),
          model,
        }, noop, noop);
        return { reply: res.thread.messages.at(-1)!, captured };
      } finally {
        db.close();
      }
    };

    // 1. 完整回执与早期摘录能共存：不提前省略读取原文
    const fullChars = isPro ? 27_500 : 11_000;
    const full = await runCase(fullChars);
    assert.equal(full.reply.status, 'complete', full.reply.error);
    const fullFinal = full.captured.at(-1)!;
    assert.ok(fullFinal.messages.some((m) => m.role === 'tool' && m.content.includes('TD004_END')),
      `${model}: 可共存区间不应提前省略最新原文`);

    // 2. TD-004 核心冲突带（Flash 12,600 / 12,800 / 13,000 字；Pro 按 57,344 预算等比测试 31,400 / 31,600 / 31,800 字）
    const conflictSizes = isPro ? [31_400, 31_600, 31_800] : [12_600, 12_800, 13_000];
    for (const len of conflictSizes) {
      const res = await runCase(len);
      assert.equal(res.reply.status, 'complete', `${model} 在 ${len} 字不应报 CONTEXT_OVERFLOW: ${res.reply.error}`);
      assert.ok((res.reply.context?.excerpts.length ?? 0) >= 1, `${model} 在 ${len} 字应保留有效早期摘录`);
      const finalReq = res.captured.at(-1)!;
      // 工具调用与回执配对必须完整
      const toolCalls = finalReq.messages.filter((m) => 'toolCalls' in m && m.toolCalls.length > 0);
      const toolResults = finalReq.messages.filter((m) => m.role === 'tool');
      assert.ok(toolCalls.length >= 1 && toolCalls.length === toolResults.length, '应保持调用与回执配对');
    }

    // 3. 最小必要内容仍超限：明确报 CONTEXT_OVERFLOW
    const overflowChars = isPro ? 42_000 : 20_000;
    const over = await runCase(overflowChars);
    assert.equal(over.reply.status, 'error');
    assert.equal(over.reply.run?.failure, 'CONTEXT_OVERFLOW');
  });
}

test('Issue #6: 按 /models effort.supported_levels 校验请求，拒绝不支持档位且不静默降级或替换模型', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'haharness-effort-'));
  const cipher: SafeCipher = {
    isAvailable: () => true,
    encrypt: (plain) => Buffer.from(plain, 'utf8'),
    decrypt: (blob) => blob.toString('utf8'),
  };
  let remoteModels: { id: string; name: string; inputModalities: string[]; effort: { supportedLevels: string[]; defaultLevel?: string } }[] = [
    {
      id: 'deepseek-flash',
      name: 'DeepSeek Flash',
      inputModalities: ['text', 'image'],
      effort: { supportedLevels: ['low', 'high'], defaultLevel: 'high' },
    },
    {
      id: 'deepseek-v4-pro',
      name: 'DeepSeek Pro',
      inputModalities: ['text'],
      effort: { supportedLevels: [] },
    },
  ];
  const manager = new DeepSeekAccountManager({
    filePath: join(dir, 'account.json'),
    cipher,
    readExternal: () => ({ apiKey: '', source: 'none' }),
    verifyAccount: async () => ({
      models: remoteModels,
      balance: { isAvailable: true, balances: [{ currency: 'CNY', totalBalance: '10.00' }] },
    }),
  });
  const saved = await manager.save('sk-effort-test-key');
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.status.availableModels.find((m) => m.id === 'deepseek-flash')?.efforts, ['off', 'low', 'high']);
  assert.deepEqual(saved.status.availableModels.find((m) => m.id === 'deepseek-v4-pro')?.efforts, ['off']);

  // 持久化重启后 effort 元数据仍保留
  const reloaded = new DeepSeekAccountManager({
    filePath: join(dir, 'account.json'),
    cipher,
    readExternal: () => ({ apiKey: '', source: 'none' }),
  });
  assert.deepEqual(reloaded.availableModels().find((m) => m.id === 'deepseek-flash')?.efforts, ['off', 'low', 'high']);
  assert.deepEqual(reloaded.availableModels().find((m) => m.id === 'deepseek-v4-pro')?.efforts, ['off']);

  let calls = 0;
  const runtime = assemble([...chatSources, {
    id: 'mock-effort-check',
    install(api) {
      installContext(api, desktopCounter());
      api.register(runLoop, boundedLoop);
      api.register(generateMessage, (input) => {
        calls++;
        return { model: input.model!, text: 'ok' };
      });
    },
  }]);
  const db = new Conversations(':memory:', () => runtime, 'search', {
    checkModel: (id, effort, thinking) => manager.checkModel(id, effort, thinking),
    supportsImage: (id) => manager.supportsImage(id),
  });
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  // Flash 不支持 max -> 拒绝，零模型请求，绝不静默降级为 high
  await assert.rejects(
    db.ask('e1', { type: 'send', question: '测试 max', model: 'deepseek-flash', thinkingEffort: 'max', thinking: true }, noop, noop),
    /不支持「最高」思考强度/,
  );
  // Pro 仅支持 off -> 开启 low 或旧式 thinking:true 均拒绝
  await assert.rejects(
    db.ask('e2', { type: 'send', question: '测试 pro low', model: 'deepseek-v4-pro', thinkingEffort: 'low', thinking: true }, noop, noop),
    /不支持「低」思考强度/,
  );
  await assert.rejects(
    db.ask('e3', { type: 'send', question: '测试 legacy thinking', model: 'deepseek-v4-pro', thinking: true }, noop, noop),
    /不支持开启深度思考/,
  );
  assert.equal(calls, 0);

  // Flash 支持 high -> 正常通过；随后刷新模型能力取消 high 后，regenerate 同样拒绝而非静默降级
  const ok = await db.ask('e4', { type: 'send', question: '允许 high', model: 'deepseek-flash', thinkingEffort: 'high', thinking: true }, noop, noop);
  assert.equal(ok.thread.messages.at(-1)?.status, 'complete');
  assert.equal(calls, 1);

  remoteModels = [
    { id: 'deepseek-flash', name: 'DeepSeek Flash', inputModalities: ['text', 'image'], effort: { supportedLevels: ['low'] } },
  ];
  await manager.refresh();
  await assert.rejects(
    db.ask('e4', { type: 'regenerate', target: ok.thread.messages[0]!.id }, noop, noop),
    /不支持「高」思考强度/,
  );
  assert.equal(calls, 1);
});
