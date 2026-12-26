import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore } from '@haharness/hacore';
import {
  compactTask,
  createCatalog,
  createDiscovery,
  createTaskManager,
  mentionChoices,
  normalizeTasks,
  summarizeTask,
  taskAbility,
  taskGrants,
  taskInstructions,
  toolset,
  type TaskSnapshot,
} from '@haharness/ability';

const context = { core: createHacore(), signal: new AbortController().signal };

function setup(initial?: readonly TaskSnapshot[]) {
  let revision = 0;
  const changes: (readonly TaskSnapshot[])[] = [];
  const manager = createTaskManager({
    ...(initial && { initial }),
    revision: () => revision,
    onChange: (list) => changes.push(list),
  });
  const catalog = createCatalog(toolset(manager.tool), () => true);
  const run = (args: Record<string, unknown>) => catalog.execute(manager.tool.id, args, context);
  return { manager, catalog, run, changes, setRevision: (r: number) => { revision = r; } };
}

test('Task 能力可通过 Task 与“任务”发现，不联网且不自动建单', () => {
  const directory = createDiscovery(() => [taskAbility]);
  assert.equal(mentionChoices(directory, 'Task')[0]?.id, 'manage.task');
  assert.equal(mentionChoices(directory, '任务')[0]?.title, 'Task');
  assert.equal(mentionChoices(directory, '记忆').length, 0);
  assert.equal(taskAbility.network, false);
  assert.equal(taskAbility.requestable, false);
  const grants = taskGrants(directory.discover({ available: true }), [taskAbility.id], directory);
  assert.ok(grants.has(taskAbility.id));
  assert.ok(grants.permits('task.manage'));
  assert.match(taskInstructions, /task\.manage/);
});

test('建单、合并推进、最后一步自动结项与查看快照', async () => {
  const { manager, run, changes } = setup();
  const empty = await run({ action: 'view' });
  assert.equal(empty.status, 'success');
  assert.equal(manager.current(), undefined);

  const created = await run({
    action: 'create',
    title: '核对活动安排',
    steps: '提取两份安排的时间|对比重叠时段|整理调整建议',
  });
  assert.equal(created.status, 'success');
  const first = manager.current()!;
  assert.equal(first.id, 't1');
  assert.equal(first.status, 'active');
  assert.deepEqual(first.steps.map((s) => [s.id, s.status]), [
    ['s1', 'pending'], ['s2', 'pending'], ['s3', 'pending'],
  ]);
  assert.equal(summarizeTask(first).label, '已完成 0/3');

  // 同一修订存在 active 清单时拒绝覆盖建单
  const overwrite = await run({ action: 'create', title: '另一件事', steps: '步骤一' });
  assert.equal(overwrite.status, 'failed');
  assert.equal(manager.current()?.id, 't1');

  // 合并提交：完成 s1 并开始 s2（允许附带简短 reason）
  const step1 = await run({ action: 'update', complete: 's1', start: 's2', reason: '已完成时间提取' });
  assert.equal(step1.status, 'success');
  assert.equal(summarizeTask(manager.current()!).label, '已完成 1/3');
  assert.equal(summarizeTask(manager.current()!).inProgress?.id, 's2');

  const step2 = await run({ action: 'update', complete: 's2', start: 's3' });
  assert.equal(step2.status, 'success');
  assert.equal(summarizeTask(manager.current()!).label, '已完成 2/3');

  // 完成最后一步时自动结项
  const step3 = await run({ action: 'update', complete: 's3' });
  assert.equal(step3.status, 'success');
  assert.equal(manager.current()!.status, 'completed');
  assert.equal(summarizeTask(manager.current()!).label, '已完成 3/3');
  assert.equal(summarizeTask(manager.current()!).unresolved, false);
  assert.equal(changes.length, 4);
});

test('改标题、增项、重排、单步取消后旧 ID 不错位，全取消显示已取消', async () => {
  const { manager, run } = setup();
  await run({ action: 'create', title: '活动冲突核对', steps: '提取时间|对比冲突|给出建议', start: '1' });
  assert.equal(manager.current()!.steps[0]!.status, 'in_progress');

  // 取消 s2 后，s3 仍保持 s3；追加步骤获得新 ID s4；重排不改 ID
  const mid = await run({
    action: 'update',
    complete: 's1',
    cancel: 's2',
    step: 's3',
    text: '整理最终冲突列表',
    add: '复核时间区段',
    after: 's1',
  });
  assert.equal(mid.status, 'success');
  const snap = manager.current()!;
  assert.deepEqual(snap.steps.map((s) => [s.id, s.title, s.status]), [
    ['s1', '提取时间', 'completed'],
    ['s4', '复核时间区段', 'pending'],
    ['s2', '对比冲突', 'cancelled'],
    ['s3', '整理最终冲突列表', 'pending'],
  ]);
  assert.equal(summarizeTask(snap).label, '完成 1/3 · 取消 1');

  // 重排步骤顺序
  const reordered = await run({ action: 'update', order: 's1,s3,s4,s2', start: 's3' });
  assert.equal(reordered.status, 'success');
  assert.deepEqual(manager.current()!.steps.map((s) => s.id), ['s1', 's3', 's4', 's2']);

  // 非法标识、数字序号、重复完成、取消已完成步骤、错误 taskId 均拒绝且不破坏状态
  const versionBefore = manager.current()!.version;
  for (const bad of [
    { action: 'update', complete: '1' },
    { action: 'update', complete: 's99' },
    { action: 'update', complete: 's1' },
    { action: 'update', complete: 's2' },
    { action: 'update', cancel: 's1' },
    { action: 'update', start: 's2' },
    { action: 'update', taskId: 't99', complete: 's3' },
    { action: 'update', order: 's1,s3' },
  ]) {
    const res = await run(bad);
    assert.equal(res.status, 'failed', JSON.stringify(bad));
  }
  assert.equal(manager.current()!.version, versionBefore);

  // 新建一个清单并全部取消，避免出现 0/0 或 100%
  await run({ action: 'cancel', reason: '切换新演示' });
  await run({ action: 'create', title: '测试全取消', steps: '步骤甲|步骤乙' });
  const allCancel = await run({ action: 'update', cancel: 's5,s6' });
  assert.equal(allCancel.status, 'success');
  assert.equal(manager.current()!.status, 'cancelled');
  assert.equal(summarizeTask(manager.current()!).label, '已取消');
});

test('取消整项后重建新清单、修订过期提示与 finish 不自动补勾', async () => {
  const { manager, run, setRevision } = setup();
  await run({ action: 'create', title: '原任务', steps: '步骤一|步骤二', start: 'first' });
  await run({ action: 'update', complete: 's1', start: 's2' });

  // 用户修订后，旧清单上下文显式标注 outdated
  setRevision(1);
  assert.equal(compactTask(manager.current()!, 1).outdated, true);

  // 取消旧清单并新建，历史保留两份，旧清单标记已取消，新清单从头计数
  const cancelled = await run({ action: 'cancel', reason: '用户改做另一件事' });
  assert.equal(cancelled.status, 'success');
  assert.equal(manager.current()!.status, 'cancelled');
  assert.equal(manager.current()!.steps[0]!.status, 'completed');
  assert.equal(manager.current()!.steps[1]!.status, 'pending');

  const rebuilt = await run({ action: 'create', title: '新任务', steps: '新第一步|新第二步' });
  assert.equal(rebuilt.status, 'success');
  assert.equal(manager.snapshots().length, 2);
  assert.equal(manager.current()!.id, 't2');
  assert.equal(summarizeTask(manager.current()!).label, '已完成 0/2');

  // finish 时若仍有待办，绝不自动补勾
  const partial = await run({ action: 'finish', complete: 's3', reason: '其余项待用户确认' });
  assert.equal(partial.status, 'success');
  const last = manager.current()!;
  assert.equal(last.status, 'active');
  assert.equal(last.reason, '其余项待用户确认');
  assert.equal(summarizeTask(last).label, '已完成 1/2');
  assert.equal(summarizeTask(last).unresolved, true);
  assert.deepEqual(last.steps.map((s) => s.status), ['completed', 'pending']);
});

test('旧 plans 兼容转换与恢复初始快照不碰撞 ID', async () => {
  const legacy = normalizeTasks(undefined, [{ steps: ['检索', '核对', '总结'], completed: 1 }], 2);
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0]!.revision, 2);
  assert.equal(summarizeTask(legacy[0]!).label, '已完成 1/3');

  const restored = setup([
    {
      id: 't2',
      title: '恢复中的清单',
      status: 'active',
      version: 3,
      revision: 0,
      steps: [
        { id: 's4', title: '已完成步骤', status: 'completed' },
        { id: 's5', title: '待办步骤', status: 'pending' },
      ],
    },
  ]);
  const added = await restored.run({ action: 'update', add: '新增步骤' });
  assert.equal(added.status, 'success');
  assert.equal(restored.manager.current()!.steps.at(-1)!.id, 's6');
});

test('P1：已完成步骤禁止改名且混合调用保持原子性', async () => {
  const { manager, run } = setup();
  await run({ action: 'create', title: '核对与汇报', steps: '查冲突|给建议', start: '1' });
  await run({ action: 'update', complete: 's1', start: 's2' });
  const before = manager.current()!;

  // 禁止把已完成步骤改名为其他工作
  const renameDone = await run({ action: 'update', step: 's1', text: '发出邮件' });
  assert.equal(renameDone.status, 'failed');
  assert.match(renameDone.summary, /已完成.*不能直接修改标题/);
  assert.deepEqual(manager.current(), before);

  // 同一次调用同时含合法变更（完成 s2）和非法变更（改已完成步骤 s1 标题）须整体回滚
  const mixed = await run({ action: 'update', step: 's1', text: '发出邮件', complete: 's2' });
  assert.equal(mixed.status, 'failed');
  assert.deepEqual(manager.current(), before);

  // 进行中与待处理步骤仍可正常改名，补充工作可通过 add 添加
  const renameInProgress = await run({ action: 'update', step: 's2', text: '给调整建议', add: '确认是否需发邮件' });
  assert.equal(renameInProgress.status, 'success');
  assert.equal(manager.current()!.steps[0]!.title, '查冲突');
  assert.equal(manager.current()!.steps[1]!.title, '给调整建议');
  assert.equal(manager.current()!.steps[2]!.title, '确认是否需发邮件');
});

test('P1：动作级防重拦截连续重复变更，不影响 view、实质变化后操作、修订及新任务', async () => {
  const { manager, run, setRevision } = setup();
  await run({ action: 'create', title: '场地核对', steps: '查冲突|给建议' });

  // 连续两次 add 相同步骤，第二次被防重拦截，不产生重复项
  const add1 = await run({ action: 'update', add: '补查场地' });
  assert.equal(add1.status, 'success');
  assert.equal(manager.current()!.steps.length, 3);

  // 中间多次 view 不受影响，也不清除防重保护
  assert.equal((await run({ action: 'view' })).status, 'success');
  assert.equal((await run({ action: 'view' })).status, 'success');

  const add2 = await run({ action: 'update', add: '补查场地' });
  assert.equal(add2.status, 'failed');
  assert.match(add2.summary, /重复提交/);
  assert.equal(manager.current()!.steps.length, 3);

  // 发生实质性状态变化（如完成步骤）后，允许根据新情况再次添加
  assert.equal((await run({ action: 'update', complete: 's1' })).status, 'success');
  const add3 = await run({ action: 'update', add: '补查场地' });
  assert.equal(add3.status, 'success');
  assert.equal(manager.current()!.steps.length, 4);

  // 连续重复 finish 不破坏状态也不重复推进版本
  const f1 = await run({ action: 'finish', reason: '暂存结果' });
  assert.equal(f1.status, 'success');
  const versionAfterFinish = manager.current()!.version;
  const f2 = await run({ action: 'finish', reason: '暂存结果' });
  assert.equal(f2.status, 'failed');
  assert.equal(manager.current()!.version, versionAfterFinish);

  // 用户修订后不误拦同类操作
  setRevision(1);
  const f3 = await run({ action: 'finish', reason: '暂存结果' });
  assert.equal(f3.status, 'success');

  // 取消并重建新任务后不误拦同类操作；连续重复 cancel 不破坏状态
  assert.equal((await run({ action: 'cancel', reason: '换方向' })).status, 'success');
  const cancelAgain = await run({ action: 'cancel', reason: '换方向' });
  assert.equal(cancelAgain.status, 'failed');
  assert.equal((await run({ action: 'create', title: '新任务', steps: '查冲突|给建议' })).status, 'success');
  assert.equal((await run({ action: 'update', add: '补查场地' })).status, 'success');
});

test('P2：update 参数严格校验，拒绝数字序号与单项字段传多个 ID', async () => {
  const { manager, run } = setup();
  await run({ action: 'create', title: '参数边界测试', steps: '步骤一|步骤二|步骤三', start: '1' });
  const before = manager.current()!;

  // update 中 start 传入数字序号 '2' 应明确报错且不产生部分修改
  const numStart = await run({ action: 'update', complete: 's1', start: '2' });
  assert.equal(numStart.status, 'failed');
  assert.match(numStart.summary, /稳定步骤 ID/);
  assert.deepEqual(manager.current(), before);

  // step / after / start 传入多个 ID 应全部拒绝，不静默忽略第二项
  for (const bad of [
    { action: 'update', step: 's1,s2', text: '重新核对' },
    { action: 'update', add: '追加项', after: 's1,s2' },
    { action: 'update', start: 's2,s3' },
  ]) {
    const res = await run(bad);
    assert.equal(res.status, 'failed', JSON.stringify(bad));
    assert.match(res.summary, /单个/);
    assert.deepEqual(manager.current(), before);
  }

  // 确认工具描述清晰区分 create 与 update 对 start 的要求
  const props = manager.tool.parameters.properties as Record<string, { description?: string }>;
  assert.match(props.start!.description!, /create.*update.*ID/);
  assert.match(props.step!.description!, /单个/);
  assert.match(props.after!.description!, /单个/);
});
