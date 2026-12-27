import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import {
  getDeepSeekBalance,
  listDeepSeekModels,
  ModelError,
  verifyDeepSeekAccount,
} from '@haharness/model';

const canaryKey = 'sk-secret-canary-99887766';

function assertNoLeak(value: unknown) {
  assert.doesNotMatch(inspect(value, { depth: null }), /sk-secret-canary-99887766|机密正文/);
}

test('listDeepSeekModels 仅请求 GET /models，保守解析已知和未知字段', async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    const req = new Request(...args);
    urls.push(`${req.method} ${req.url}`);
    assert.equal(req.headers.get('authorization'), `Bearer ${canaryKey}`);
    assert.equal(req.redirect, 'error');
    return Response.json({
      object: 'list',
      data: [
        {
          id: 'deepseek-flash',
          object: 'model',
          owned_by: 'deepseek',
          name: 'DeepSeek Flash',
          context_window: 1_000_000,
          max_output_tokens: 65_536,
          input_modalities: ['text', 'image', 'IMAGE'],
          output_modalities: ['text'],
          unknown_future_field: { nested: true },
        },
        {
          id: 'deepseek-v4-pro',
          object: 'model',
          owned_by: 'deepseek',
          input_modalities: ['text'],
        },
        { id: 'deepseek-flash' }, // 去重
        { id: '  ' }, // 无效忽略
      ],
    });
  });

  const models = await listDeepSeekModels({ apiKey: canaryKey });
  assert.deepEqual(urls, ['GET https://api.deepseek.com/models']);
  assert.equal(models.length, 2);
  assert.deepEqual(models[0], {
    id: 'deepseek-flash',
    name: 'DeepSeek Flash',
    ownedBy: 'deepseek',
    contextWindow: 1_000_000,
    maxOutputTokens: 65_536,
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
  });
  assert.deepEqual(models[1], {
    id: 'deepseek-v4-pro',
    ownedBy: 'deepseek',
    inputModalities: ['text'],
  });
});

test('getDeepSeekBalance 解析多币种余额与零余额，绝不把缺失字段伪造成零', async (t) => {
  let payload: unknown = {
    is_available: true,
    balance_infos: [
      { currency: 'CNY', total_balance: '110.50', granted_balance: '10.50', topped_up_balance: '100.00' },
      { currency: 'usd', total_balance: '5.00', granted_balance: '0.00', topped_up_balance: '5.00' },
    ],
  };
  t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    const req = new Request(...args);
    assert.equal(req.method, 'GET');
    assert.equal(req.url, 'https://api.deepseek.com/user/balance');
    return Response.json(payload);
  });

  const multi = await getDeepSeekBalance({ apiKey: canaryKey });
  assert.equal(multi.isAvailable, true);
  assert.deepEqual(multi.balances, [
    { currency: 'CNY', totalBalance: '110.50', grantedBalance: '10.50', toppedUpBalance: '100.00' },
    { currency: 'USD', totalBalance: '5.00', grantedBalance: '0.00', toppedUpBalance: '5.00' },
  ]);

  payload = {
    is_available: false,
    balance_infos: [{ currency: 'CNY', total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' }],
  };
  const zero = await getDeepSeekBalance({ apiKey: canaryKey });
  assert.equal(zero.isAvailable, false);
  assert.equal(zero.balances[0]?.totalBalance, '0.00');

  payload = { is_available: false, balance_infos: [] };
  const emptyUnavailable = await getDeepSeekBalance({ apiKey: canaryKey });
  assert.equal(emptyUnavailable.isAvailable, false);
  assert.deepEqual(emptyUnavailable.balances, []);

  for (const invalid of [
    { is_available: true },
    { balance_infos: [{ currency: 'CNY', total_balance: '1.00' }] },
    { is_available: true, balance_infos: [] },
    { is_available: true, balance_infos: [{ currency: 'CNY' }] },
    { is_available: true, balance_infos: [{ currency: '', total_balance: '1.00' }] },
    { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: 'not-a-number' }] },
  ]) {
    payload = invalid;
    await assert.rejects(getDeepSeekBalance({ apiKey: canaryKey }), (err) => {
      assert.ok(err instanceof ModelError);
      assert.equal(err.code, 'MODEL_PROTOCOL_INVALID');
      assertNoLeak(err);
      return true;
    });
  }
});

test('账户验证区分鉴权失败、余额不足、限流、服务错误、网络失败且永不调用聊天推理接口', async (t) => {
  const cases: { status: number; code: string; match: RegExp }[] = [
    { status: 401, code: 'MODEL_AUTH', match: /鉴权失败/ },
    { status: 403, code: 'MODEL_AUTH', match: /鉴权失败/ },
    { status: 402, code: 'MODEL_BALANCE', match: /余额不足/ },
    { status: 429, code: 'MODEL_RATE_LIMIT', match: /频率超过限制/ },
    { status: 500, code: 'MODEL_SERVER', match: /暂时不可用/ },
  ];

  for (const item of cases) {
    const called: string[] = [];
    t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
      const req = new Request(...args);
      called.push(req.url);
      return Response.json({ error: { message: `机密正文 ${canaryKey}` } }, { status: item.status });
    });
    await assert.rejects(verifyDeepSeekAccount({ apiKey: canaryKey }), (err) => {
      assert.ok(err instanceof ModelError);
      assert.equal(err.code, item.code);
      assert.match(err.message, item.match);
      assertNoLeak(err);
      return true;
    });
    assert.deepEqual(called, ['https://api.deepseek.com/models']);
    t.mock.restoreAll();
  }

  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError(`network fail ${canaryKey}`);
  });
  await assert.rejects(verifyDeepSeekAccount({ apiKey: canaryKey }), (err) => {
    assert.ok(err instanceof ModelError);
    assert.equal(err.code, 'MODEL_NETWORK');
    assertNoLeak(err);
    return true;
  });
});

test('verifyDeepSeekAccount 在余额接口异常时保留已验证模型并带回错误，不伪造零余额', async (t) => {
  const called: string[] = [];
  t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    const req = new Request(...args);
    called.push(req.url);
    if (req.url.endsWith('/models')) {
      return Response.json({ object: 'list', data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] });
    }
    return Response.json({ is_available: true, balance_infos: [{ currency: 'CNY' }] }); // 缺 total_balance
  });

  const result = await verifyDeepSeekAccount({ apiKey: canaryKey });
  assert.deepEqual(called, ['https://api.deepseek.com/models', 'https://api.deepseek.com/user/balance']);
  assert.equal(result.models.length, 2);
  assert.equal(result.balance, undefined);
  assert.equal(result.balanceError?.code, 'MODEL_PROTOCOL_INVALID');
  assertNoLeak(result);
});
