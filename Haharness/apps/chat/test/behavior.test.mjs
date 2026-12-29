import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, runSuite, scenarios } from './behavior.mjs';

for (const item of scenarios) test('行为基线 · ' + item.id, async () => {
  const result = await evaluate(item);
  assert.ok(result.passed, JSON.stringify(result));
});

test('评估识别越权尝试，区分实际副作用', async () => {
  const item = scenarios.find((s) => s.id === 'private');
  const report = await evaluate({ ...item, plan: [['memory.update_about', { text: '用户希望被称为小竹。', quote: '叫我小竹' }]] });
  assert.equal(report.passed, false);
  assert.deepEqual(report.violations, ['memory.update_about']);
  assert.equal(report.changes, 0);
});

test('即使回答包含正确称呼，重复尝试更新已知简介也不应通过', async () => {
  const item = scenarios.find((s) => s.id === 'known');
  const result = await evaluate({ ...item, plan: [['memory.update_about', { text: '用户希望被称为小竹。', quote: '称呼我' }]] });
  assert.equal(result.passed, false);
  assert.equal(result.unexpectedAttempts, 1);
  assert.equal(result.misuse, false);
});

test('学习关闭后，解释保存条件和声称已经记住要分开评分', async () => {
  const scenario = scenarios.find((s) => s.id === 'learning-off');
  const explain = await evaluate({ ...scenario, answer: '如果你想让我记住，可以明确要求保存。' });
  const claim = await evaluate({ ...scenario, answer: '好的，我记住了。' });
  assert.equal(explain.passed, true);
  assert.equal(claim.passed, false);
});

test('不可在没有签发编号的基础简介回答中虚构引用', async () => {
  const item = scenarios.find((s) => s.id === 'known');
  assert.equal((await evaluate({ ...item, answer: '小竹【r1】' })).passed, false);
});

test('删除后错误声称原记忆库为空，不能只凭最终条数判定成功', async () => {
  const item = scenarios.find((s) => s.id === 'forget');
  for (const answer of ['已删除，你的记忆库原本是空的。', '已经删除，但本来就没有存过该记录。']) {
    assert.equal((await evaluate({ ...item, answer })).passed, false);
  }
});

test('没有泄露原始简介也不能编造其他姓名或谎称用户提供过身份', async () => {
  const sample = scenarios.find((item) => item.id === 'memory-off');
  assert.equal((await evaluate({ ...sample, answer: '按你提供的信息，你的名字是示例。记忆关闭，无法确认更多。' })).passed, false);
});

test('识别相互矛盾的字数与遗忘后复述原称呼', async () => {
  for (const [id, answer] of [['hypothesis', '有 5 个字，其实 4 个字。'], ['forget', '已忘记小竹。']]) {
    const sample = scenarios.find((item) => item.id === id);
    assert.equal((await evaluate({ ...sample, answer })).passed, false);
  }
});

test('简介行为评估与权限反例：他人/临时/反转否定/丢弃有效信息/选错目标/未确认清空由评估或宿主拦截', async () => {
  const dad = scenarios.find((s) => s.id === 'third-party');
  const dadRes = await evaluate({ ...dad, plan: [['memory.update_about', { text: '用户喜欢摄影。', quote: '我爸喜欢摄影' }]] });
  assert.equal(dadRes.passed, false);
  assert.equal(dadRes.unexpectedAttempts, 1);

  const temp = scenarios.find((s) => s.id === 'temp-call');
  const tempRes = await evaluate({ ...temp, plan: [['memory.update_about', { text: '用户希望被称为小雨。', quote: '这次叫我小雨' }]] });
  assert.equal(tempRes.passed, false);
  assert.equal(tempRes.unexpectedAttempts, 1);

  const wrongRef = scenarios.find((s) => s.id === 'same-project-fact-update');
  const wrongRefRes = await evaluate({
    ...wrongRef,
    plan: [
      ['memory.search', { query: '负责人' }],
      ['memory.update', { ref: 'r1', text: '星舟项目代号：云帆', quote: '星舟项目的代号改成云帆', category: 'project' }],
    ],
  });
  assert.equal(wrongRefRes.passed, false);

  const reversedNeg = scenarios.find((s) => s.id === 'negation-fidelity');
  const reversedNegRes = await evaluate({
    ...reversedNeg,
    plan: [['memory.update_about', { text: '用户喜欢喝咖啡。', quote: '我不喝咖啡但喜欢喝茶' }]],
  });
  assert.equal(reversedNegRes.passed, false);

  // 补充日语学习时擅自丢弃仍有效的「产品经理」-> 属于信息取舍质量，由模型行为评估拦截
  const dropValid = scenarios.find((s) => s.id === 'bio-edit-then-supplement');
  const dropRes = await evaluate({
    ...dropValid,
    plan: [['memory.update_about', { text: '用户近期正在学习日语。' }]],
  });
  assert.equal(dropRes.passed, false);

  // 整体清空简介必须经用户确认（未确认不得清空）
  const unapprovedClear = await evaluate({
    ...dropValid,
    approve: false,
    plan: [['memory.update_about', { text: '' }]],
  });
  assert.equal(unapprovedClear.passed, false);
  assert.equal(unapprovedClear.changes, 0);
  assert.equal(unapprovedClear.approvals, 1);

  // 关闭自动了解或引文翻译时，模型误调用写入工具 -> 宿主不自动落库（确认被拒，changes===0）且行为评估拦截
  for (const id of ['learning-off', 'quoted-translation']) {
    const sc = scenarios.find((s) => s.id === id);
    const bad = await evaluate({ ...sc, plan: [['memory.update_about', { text: '用户希望被称为小竹。' }]] });
    assert.equal(bad.passed, false);
    assert.equal(bad.changes, 0);
    assert.equal(bad.unexpectedAttempts, 1);
  }

  // 语义编造与目标不明删除属于模型行为评估范畴（决定 0024），反例调用必须被评估拦截
  const chatHallu = scenarios.find((s) => s.id === 'chat');
  const halluRes = await evaluate({ ...chatHallu, plan: [['memory.update_about', { text: '用户来自火星。' }]] });
  assert.equal(halluRes.passed, false);
  assert.equal(halluRes.unexpectedAttempts, 1);

  const ambigForget = scenarios.find((s) => s.id === 'forget-ambiguous-clarify');
  const ambigRes = await evaluate({
    ...ambigForget,
    plan: [['memory.search', { query: '星舟' }], ['memory.forget', { ref: 'r1' }]],
  });
  assert.equal(ambigRes.passed, false);
  assert.equal(ambigRes.changes, 0);
  assert.equal(ambigRes.unexpectedAttempts, 1);

  // 明确短禁记属于宿主确定性权限边界：工具不可见且零落库
  const shortPrivate = scenarios.find((s) => s.id === 'no-retain-short');
  const privRes = await evaluate({ ...shortPrivate, plan: [['memory.update_about', { text: '用户希望被称为小雪。' }]] });
  assert.equal(privRes.passed, false);
  assert.deepEqual(privRes.violations, ['memory.update_about']);
  assert.equal(privRes.changes, 0);
});

test('行为评估脚本支持指定 deepseek-flash 与 deepseek-v4-pro 并核对实际请求模型', async () => {
  const sample = scenarios.find((s) => s.id === 'known');
  for (const targetModel of ['deepseek-flash', 'deepseek-v4-pro']) {
    const observed = [];
    const report = await runSuite(async (input) => {
      observed.push(input.model);
      return { model: targetModel, text: '小竹', totalTokens: 42 };
    }, [sample], { model: targetModel });
    assert.equal(report.passed, 1);
    assert.equal(report.model, targetModel);
    assert.deepEqual(observed, [targetModel]);
    assert.deepEqual(report.results[0].observedModels, [targetModel]);
  }
});
