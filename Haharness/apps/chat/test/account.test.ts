import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { generateMessage, ModelError, type AccountVerification } from '@haharness/model';
import { Conversations, DeepSeekAccountManager, maskApiKey, type SafeCipher } from '@haharness/chat/conversations';

const canaryA = 'sk-canary-alpha-11223344';
const canaryB = 'sk-canary-bravo-55667788';
const canaryEnv = 'sk-canary-envkey-99001122';

function mockCipher(available = true): SafeCipher {
  return {
    isAvailable: () => available,
    // 简单可逆变换，确保磁盘不出现明文，同时可检测损坏密文
    encrypt: (plain) => Buffer.from('ENC:' + Buffer.from(plain, 'utf8').toString('hex'), 'utf8'),
    decrypt: (blob) => {
      const text = blob.toString('utf8');
      if (!text.startsWith('ENC:')) throw new Error('corrupted');
      return Buffer.from(text.slice(4), 'hex').toString('utf8');
    },
  };
}

function makeTempDir(t: TestContext, beforeClean?: () => void) {
  const dir = mkdtempSync(join(tmpdir(), 'haharness-account-'));
  t.after(() => {
    beforeClean?.();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return dir;
}

const okVerification = (currency = 'CNY', total = '88.00'): AccountVerification => ({
  models: [
    { id: 'deepseek-flash', name: 'DeepSeek Flash', inputModalities: ['text', 'image'] },
    { id: 'deepseek-v4-pro', name: 'DeepSeek Pro', inputModalities: ['text'] },
  ],
  balance: {
    isAvailable: true,
    balances: [{ currency, totalBalance: total, grantedBalance: '8.00', toppedUpBalance: '80.00' }],
  },
});

test('脱敏展示不泄露密钥中间段', () => {
  assert.equal(maskApiKey(canaryA), 'sk-••••3344');
  assert.equal(maskApiKey('shortkey'), '••••••••');
  assert.doesNotMatch(maskApiKey(canaryA), /canary-alpha/);
});

test('安全存储不写明文；不可加密时拒绝保存且不静默降级', async (t) => {
  const dir = makeTempDir(t);
  const filePath = join(dir, 'deepseek-account.json');

  const noCipher = new DeepSeekAccountManager({
    filePath,
    cipher: mockCipher(false),
    readExternal: () => ({ apiKey: '', source: 'none' }),
    verifyAccount: async () => okVerification(),
  });
  const rejected = await noCipher.save(canaryA);
  assert.equal(rejected.ok, false);
  assert.match(rejected.error?.message ?? '', /加密存储|明文/);
  assert.equal(existsSync(filePath), false);
  assert.equal(noCipher.status().configured, false);

  const mgr = new DeepSeekAccountManager({
    filePath,
    cipher: mockCipher(true),
    readExternal: () => ({ apiKey: '', source: 'none' }),
    verifyAccount: async () => okVerification(),
  });
  const saved = await mgr.save(canaryA);
  assert.equal(saved.ok, true);
  assert.equal(saved.status.source, 'saved');
  assert.equal(saved.status.masked, 'sk-••••3344');

  const rawDisk = readFileSync(filePath, 'utf8');
  assert.doesNotMatch(rawDisk, /sk-canary-alpha-11223344|canary-alpha/);
  assert.doesNotMatch(JSON.stringify(saved), /sk-canary-alpha-11223344|canary-alpha/);

  // 重启后无需重新填写即可恢复
  const reopened = new DeepSeekAccountManager({
    filePath,
    cipher: mockCipher(true),
    readExternal: () => ({ apiKey: '', source: 'none' }),
  });
  assert.equal(reopened.status().configured, true);
  assert.equal(reopened.status().source, 'saved');
  assert.equal(reopened.status().masked, 'sk-••••3344');
  assert.equal(reopened.status().balance?.balances[0]?.totalBalance, '88.00');

  // 密文损坏时明确标记，不静默回退
  writeFileSync(filePath, JSON.stringify({ version: 1, encryptedKey: Buffer.from('BROKEN').toString('base64') }));
  const broken = new DeepSeekAccountManager({
    filePath,
    cipher: mockCipher(true),
    readExternal: () => ({ apiKey: '', source: 'none' }),
  });
  assert.equal(broken.status().savedCorrupted, true);
  assert.equal(broken.status().configured, false);
});

test('优先级为本机已保存 > 环境变量 > .env，删除本机密钥回退外部配置且不改写外部来源', async (t) => {
  const dir = makeTempDir(t);
  const filePath = join(dir, 'deepseek-account.json');
  let external = { apiKey: canaryEnv, source: 'env' as const };

  const mgr = new DeepSeekAccountManager({
    filePath,
    cipher: mockCipher(true),
    readExternal: () => external,
    verifyAccount: async () => okVerification('CNY', '50.00'),
  });
  assert.equal(mgr.status().source, 'env');
  assert.equal(mgr.status().masked, 'sk-••••1122');
  assert.equal(mgr.status().savedExists, false);

  await mgr.save(canaryA);
  assert.equal(mgr.status().source, 'saved');
  assert.equal(mgr.status().fallbackSource, 'env');
  assert.equal(mgr.status().masked, 'sk-••••3344');

  const removed = mgr.remove();
  assert.equal(removed.deleted, true);
  assert.equal(removed.status.source, 'env');
  assert.equal(removed.status.masked, 'sk-••••1122');
  assert.equal(removed.status.balance, undefined); // 绝不残留旧账号余额
  assert.equal(external.apiKey, canaryEnv);
});

test('更换失败保留原配置；迟到刷新与并发更换不串用旧账户余额或覆盖新配置', async (t) => {
  const dir = makeTempDir(t);
  const filePath = join(dir, 'deepseek-account.json');
  const slowRefresh = Promise.withResolvers<AccountVerification>();
  const slowSaveB = Promise.withResolvers<AccountVerification>();
  let call = 0;

  const mgr = new DeepSeekAccountManager({
    filePath,
    cipher: mockCipher(true),
    readExternal: () => ({ apiKey: '', source: 'none' }),
    verifyAccount: async ({ apiKey }) => {
      call++;
      if (apiKey === canaryA && call === 1) return okVerification('CNY', '10.00');
      if (apiKey === 'sk-bad-key-000000') throw new ModelError('DeepSeek 鉴权失败（HTTP 401）。', 'MODEL_AUTH');
      if (apiKey === canaryA) return slowRefresh.promise;
      if (apiKey === canaryB) return slowSaveB.promise;
      return okVerification('USD', '99.00');
    },
  });

  assert.equal((await mgr.save(canaryA)).ok, true);
  const runtimeBefore = mgr.runtime();

  // 更换为无效密钥：原配置与原 Runtime 均不被破坏
  const failed = await mgr.save('sk-bad-key-000000');
  assert.equal(failed.ok, false);
  assert.equal(failed.error?.code, 'MODEL_AUTH');
  assert.equal(mgr.runtime(), runtimeBefore);
  assert.equal(mgr.status().masked, 'sk-••••3344');
  assert.equal(mgr.status().balance?.balances[0]?.totalBalance, '10.00');

  // 发起慢刷新（账号 A），并发保存账号 B（慢）与账号 C（快）
  const staleRefresh = mgr.refresh();
  const staleSave = mgr.save(canaryB);
  const fastSave = await mgr.save('sk-canary-charlie-44556677');
  assert.equal(fastSave.ok, true);
  assert.equal(fastSave.status.masked, 'sk-••••6677');
  assert.equal(fastSave.status.balance?.balances[0]?.totalBalance, '99.00');

  // 旧请求迟到返回，绝不能覆盖新账号的配置和余额
  slowRefresh.resolve(okVerification('CNY', '1.23'));
  slowSaveB.resolve(okVerification('CNY', '2.34'));
  await staleRefresh;
  const staleSaveRes = await staleSave;
  assert.equal(staleSaveRes.ok, false);
  assert.equal(mgr.status().masked, 'sk-••••6677');
  assert.equal(mgr.status().balance?.balances[0]?.currency, 'USD');
  assert.equal(mgr.status().balance?.balances[0]?.totalBalance, '99.00');
});

test('保存后新任务立即使用新 Runtime，在途任务不混用凭据；删除密钥阻断在途任务并在停止后彻底失效', async (t) => {
  let chats: Conversations | undefined;
  const dir = makeTempDir(t, () => chats?.close());
  const filePath = join(dir, 'deepseek-account.json');
  const authSeen: string[] = [];
  const holdFirst = Promise.withResolvers<void>();
  const firstStarted = Promise.withResolvers<void>();

  t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    const req = new Request(...args);
    const auth = req.headers.get('authorization') ?? '';
    authSeen.push(auth);
    if (auth === `Bearer ${canaryA}` && authSeen.length === 1) {
      firstStarted.resolve();
      return new Promise<Response>((resolve, reject) => {
        req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true });
        void holdFirst.promise.then(() => {
          const event = { model: 'deepseek-flash', choices: [{ delta: { content: '来自账号A' }, finish_reason: 'stop' }] };
          resolve(new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`));
        });
      });
    }
    const label = auth === `Bearer ${canaryB}` ? '来自账号B' : '其他';
    const event = { model: 'deepseek-flash', choices: [{ delta: { content: label }, finish_reason: 'stop' }] };
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
  });

  const mgr = new DeepSeekAccountManager({
    filePath,
    cipher: mockCipher(true),
    readExternal: () => ({ apiKey: '', source: 'none' }),
    activeTasks: () => chats?.activeCount() ?? 0,
    stopActiveTasks: () => chats?.stopAll(),
    verifyAccount: async () => okVerification(),
  });
  chats = new Conversations(join(dir, 'chats.sqlite'), () => mgr.runtime());

  // 无密钥时本地操作正常，且账户管理不进入 Agent 候选目录
  assert.deepEqual(chats.list(), []);
  assert.ok(chats.choices().every((c) => !/account|balance|key/i.test(c.id)));
  const note = chats.change(chats.notebook().revision, { type: 'save', text: '本地测试记忆', section: 'about' });
  assert.equal(note.notes.length, 1);

  // 保存账号 A 并启动任务 1
  await mgr.save(canaryA);
  const job1 = chats.ask('t1', { type: 'send', question: '任务一' }, () => {}, () => {});
  await firstStarted.promise;

  // 在任务 1 运行期间保存账号 B，任务 2 立即使用账号 B，任务 1 仍只用账号 A
  await mgr.save(canaryB);
  const res2 = await chats.ask('t2', { type: 'send', question: '任务二' }, () => {}, () => {});
  assert.equal(res2.thread.messages.at(-1)?.content, '来自账号B');

  // 删除密钥时检测到任务 1 仍在运行 -> 未确认 stopActive 时阻断删除
  const blocked = mgr.remove();
  assert.equal(blocked.deleted, false);
  assert.equal(blocked.blockedByActiveTasks, 1);
  assert.equal(mgr.status().savedExists, true);

  // 确认停止任务并删除密钥 -> 任务 1 立即被中止，后续外发不再使用旧缓存
  const deleted = mgr.remove({ stopActive: true });
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.status.configured, false);
  const res1 = await job1;
  assert.equal(res1.thread.messages.at(-1)?.status, 'stopped');

  // 删除后发新请求：在本地即报错，不会发起任何带旧密钥的网络请求
  const beforeCalls = authSeen.length;
  const res3 = await chats.ask('t3', { type: 'send', question: '删后请求' }, () => {}, () => {});
  assert.equal(res3.thread.messages.at(-1)?.status, 'error');
  assert.equal(authSeen.length, beforeCalls);

  // 核查运行时工具中无账户操作，且数据库和诊断中均无明文密钥
  assert.ok(mgr.runtime().core.has(generateMessage));
  const dbBytes = readFileSync(join(dir, 'chats.sqlite'));
  assert.equal(dbBytes.includes(Buffer.from(canaryA)), false);
  assert.equal(dbBytes.includes(Buffer.from(canaryB)), false);
});
