import assert from 'node:assert/strict';
import { test } from 'node:test';
import { remainingBudget, recordUsage, RunControl, type RoundUsage } from '@haharness/loop';

test('暂停可恢复或被任务取消打断，修订只中断过期推理', async () => {
  const control = new RunControl();
  const task = new AbortController();
  const old = control.revisionSignal();
  control.pause();
  let passed = false;
  const waiting = control.checkpoint(task.signal).then(() => { passed = true; });
  control.revise();
  assert.ok(old.aborted);
  assert.ok(!control.revisionSignal().aborted);
  await Promise.resolve();
  assert.ok(!passed);
  control.resume();
  await waiting;
  assert.ok(passed);
  control.pause();
  const blocked = control.checkpoint(task.signal);
  task.abort(new Error('停止'));
  await assert.rejects(blocked, /停止/);
  control.finish();
});

test('修订、取消和结束撤下待确认项，只有用户决定属于明确答复', async () => {
  const control = new RunControl();
  const signal = new AbortController().signal;
  const outcomes: boolean[][] = [];
  const ask = (s = signal) => control.waitForDecision(s, (yes, explicit) => outcomes.push([yes, explicit]));
  const pending = ask();
  assert.throws(() => ask(), /已有确认/);
  control.revise();
  assert.deepEqual(await pending, { accepted: false, explicit: false });
  assert.throws(() => control.decide(true), /过期/);
  const next = ask();
  control.decide(false);
  assert.deepEqual(await next, { accepted: false, explicit: true });
  assert.equal((await ask(AbortSignal.abort())).explicit, false);
  const last = ask();
  control.finish();
  assert.equal((await last).explicit, false);
  assert.deepEqual(outcomes, [[false, false], [false, true], [false, false], [false, false]]);
});

test('恢复可多一次推理，修订仍受累计预算限制，未知用量按事件保留', () => {
  const limit = { steps: 8, calls: 12 };
  const spent = { steps: 7, calls: 10 };
  assert.deepEqual(remainingBudget(limit, limit, spent), { steps: 1, calls: 2 });
  assert.deepEqual(remainingBudget(limit, undefined, spent, spent, true), { steps: 2, calls: 2 });
  assert.deepEqual(remainingBudget(limit, limit, spent, spent, true), { steps: 1, calls: 2 });
  const round: RoundUsage = { revision: 2, step: 1, calls: 0, totalCalls: 10, recoveries: 1,
    remainingSteps: 0, remainingCalls: 2, knownTokens: 0 };
  recordUsage(round, { kind: 'tool', step: 1, tokens: 8, tool: 'read', ms: 15, code: 'OK', added: 1 });
  recordUsage(round, { kind: 'model', step: 2, ms: 10, tools: [], remaining: 0, mode: 'summary', code: 'REVISED' });
  assert.deepEqual([round.calls, round.totalCalls, round.remainingCalls, round.knownTokens], [1, 11, 1, 8]);
  assert.ok(round.incomplete && round.recoveryInterrupted);
  assert.equal(round.recovery, 'summary');
});
