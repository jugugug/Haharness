import type { Ability } from '../discovery.js';
import { defineTool, ToolError, type Tool } from '../tools.js';

export type TaskStepStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';
export type TaskStatus = 'active' | 'completed' | 'cancelled';

export interface TaskStep {
  readonly id: string;
  readonly title: string;
  readonly status: TaskStepStatus;
}

export interface TaskSnapshot {
  readonly id: string;
  readonly title: string;
  readonly status: TaskStatus;
  readonly version: number;
  readonly revision: number;
  readonly steps: readonly TaskStep[];
  readonly reason?: string;
}

export interface LegacyPlan {
  readonly steps: readonly string[];
  readonly completed: number;
}

export interface TaskSummary {
  readonly completed: number;
  readonly active: number;
  readonly cancelled: number;
  readonly pending: number;
  readonly inProgress?: TaskStep;
  readonly total: number;
  readonly unresolved: boolean;
  readonly label: string;
}

export const taskAbility: Ability = Object.freeze({
  id: 'manage.task',
  title: 'Task',
  icon: 'list-checks',
  network: false,
  mentionable: true,
  requestable: false,
  description: '任务管理：为多步骤工作列出有序步骤，逐项推进、调整或取消。',
  tools: Object.freeze(['task.manage']),
});

export const taskInstructions =
  '多步骤工作可用 task.manage 列清单，完成一步即更新，支持一次完成当前步并开始下一步，全部有效步骤完成时自动结项；方向变化时调整、取消步骤或 cancel 重建，不可擅自取消用户要求。结束前核对进度，未完成如实说明；仅讨论方案或简单问题不必建清单。';

const unsafeText = /密码|口令|验证码|身份证|银行卡|病历|疾病|宗教|政治倾向|住址|电话|手机号|密钥|secret|api[ _-]?key|password|token\s*[:=]|sk-[\w-]{10}|\d{10,}|\S+@\S+\.\S+|https?:|[{}]/i;
const maxStepsPerTask = 12;
const maxInitialSteps = 10;

function checkText(value: string, maxLength: number, kind: string) {
  const clean = value.trim();
  if (!clean || clean.length > maxLength || unsafeText.test(clean)) {
    throw new ToolError(`请仅提供简短的公开${kind}，不含网址、参数或敏感信息`);
  }
  return clean;
}

function parseSteps(raw: string, limit: number) {
  const items = raw.split(/(?:[|｜；;\r\n]|\\n)+/).map((s) => s.trim()).filter(Boolean);
  if (!items.length || items.length > limit) {
    throw new ToolError(`请用竖线或换行分隔 1 到 ${limit} 个简短步骤`);
  }
  return items.map((s) => checkText(s, 80, '步骤标题'));
}

function parseSingleId(raw: string, label: string) {
  const clean = raw.trim();
  if (!/^s[1-9]\d*$/.test(clean)) {
    if (/^[1-9]\d*$/.test(clean)) {
      throw new ToolError(`${label}必须使用单个稳定步骤 ID（如 s1），不可使用数字序号`);
    }
    throw new ToolError(`${label}仅支持单个有效步骤 ID（如 s1），不可传入多个标识`);
  }
  return clean;
}

function parseIds(raw: string, label: string) {
  const ids = raw.split(/[,，|｜；;\s]+/).map((s) => s.trim()).filter(Boolean);
  if (!ids.length || new Set(ids).size !== ids.length) {
    throw new ToolError(`${label}必须使用有效的步骤 ID（如 s1、s2），不可为空或重复`);
  }
  if (ids.some((id) => /^[1-9]\d*$/.test(id))) {
    throw new ToolError(`${label}在 update/finish 中必须使用稳定步骤 ID（如 s1、s2），不可使用数字序号`);
  }
  if (ids.some((id) => !/^s[1-9]\d*$/.test(id))) {
    throw new ToolError(`${label}必须使用有效的步骤 ID（如 s1、s2），不可重复`);
  }
  return ids;
}

function cloneSnapshot(task: TaskSnapshot): TaskSnapshot {
  return Object.freeze({
    ...task,
    steps: Object.freeze(task.steps.map((step) => Object.freeze({ ...step }))),
  });
}

export function summarizeTask(task: TaskSnapshot): TaskSummary {
  let completed = 0;
  let cancelled = 0;
  let pending = 0;
  let inProgress: TaskStep | undefined;
  for (const step of task.steps) {
    if (step.status === 'completed') completed++;
    else if (step.status === 'cancelled') cancelled++;
    else if (step.status === 'in_progress') inProgress = step;
    else pending++;
  }
  const total = task.steps.length;
  const active = total - cancelled;
  const unresolved = task.status === 'active' && (pending > 0 || !!inProgress);
  const label = task.status === 'cancelled' || active === 0
    ? '已取消'
    : cancelled > 0
      ? `完成 ${completed}/${active} · 取消 ${cancelled}`
      : `已完成 ${completed}/${active}`;
  return { completed, active, cancelled, pending, ...(inProgress && { inProgress }), total, unresolved, label };
}

/** 统一兼容边界：优先读取新任务快照，旧回答仅有 plans 时按只读结构转换。 */
export function normalizeTasks(
  tasks?: readonly TaskSnapshot[],
  plans?: readonly LegacyPlan[],
  planRevision = 0,
): readonly TaskSnapshot[] {
  if (tasks?.length) return tasks;
  if (!plans?.length) return [];
  return plans.map((plan, index) => {
    const done = Math.max(0, Math.min(plan.completed, plan.steps.length));
    const steps: TaskStep[] = plan.steps.map((title, i) => ({
      id: 's' + (i + 1),
      title,
      status: i < done ? 'completed' : 'pending',
    }));
    const status: TaskStatus = steps.length > 0 && done >= steps.length ? 'completed' : 'active';
    return { id: 'legacy-' + (index + 1), title: '任务计划', status, version: index + 1, revision: planRevision, steps };
  });
}

export function compactTask(task: TaskSnapshot, currentRevision?: number) {
  const summary = summarizeTask(task);
  const outdated = currentRevision !== undefined && task.revision < currentRevision;
  return {
    taskId: task.id,
    title: task.title,
    status: task.status,
    progress: summary.label,
    ...(outdated && { outdated: true, note: '这是修订前的清单，请结合最新要求决定局部更新或先取消再新建' }),
    ...(task.reason && { reason: task.reason }),
    steps: task.steps.map((s) => ({ id: s.id, title: s.title, status: s.status })),
  };
}

export function minimalTask(task: TaskSnapshot, currentRevision?: number) {
  const outdated = currentRevision !== undefined && task.revision < currentRevision;
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    ...(outdated && { outdated: true }),
    steps: task.steps.map((s) => `${s.id}[${s.status}] ${s.title}`),
  };
}

export interface TaskManagerOptions {
  initial?: readonly TaskSnapshot[];
  revision?: () => number;
  onChange?: (snapshots: readonly TaskSnapshot[]) => void;
}

export interface TaskManager {
  readonly tool: Tool;
  current(): TaskSnapshot | undefined;
  snapshots(): readonly TaskSnapshot[];
  context(minimal?: boolean): ReturnType<typeof compactTask> | ReturnType<typeof minimalTask> | undefined;
}

export function createTaskManager(options: TaskManagerOptions = {}): TaskManager {
  const history: TaskSnapshot[] = (options.initial ?? []).map(cloneSnapshot);
  const currentRevision = () => options.revision?.() ?? 0;
  let nextTask = Math.max(0, ...history.map((t) => Number(/^t(\d+)$/.exec(t.id)?.[1]) || 0)) + 1;
  let nextStep = Math.max(0, ...history.flatMap((t) => t.steps.map((s) => Number(/^s(\d+)$/.exec(s.id)?.[1]) || 0))) + 1;
  let lastMutation: { taskId: string; version: number; revision: number; signature: string } | undefined;

  const latest = () => history.at(-1);
  const emit = () => options.onChange?.(history.map(cloneSnapshot));

  function mutationSignature(input: Record<string, string | undefined>) {
    const normalized: Record<string, string> = {};
    const action = input.action?.trim();
    for (const key of Object.keys(input).sort()) {
      if (key === 'taskId' || (action === 'update' && key === 'reason')) continue;
      const value = input[key];
      if (value !== undefined) normalized[key] = value.trim();
    }
    return JSON.stringify(normalized);
  }

  function guardDuplicate(signature: string) {
    const task = latest();
    if (
      lastMutation &&
      lastMutation.signature === signature &&
      lastMutation.revision === currentRevision() &&
      lastMutation.taskId === (task?.id ?? '') &&
      lastMutation.version === (task?.version ?? 0)
    ) {
      throw new ToolError('相同的任务变更刚刚已生效，已忽略重复提交；请继续执行下一步或调整参数');
    }
  }

  function recordMutation(task: TaskSnapshot, signature: string) {
    lastMutation = { taskId: task.id, version: task.version, revision: currentRevision(), signature };
  }

  function requireActive(taskId?: string): TaskSnapshot {
    const task = latest();
    if (!task || task.status !== 'active') {
      throw new ToolError('当前没有进行中的任务清单，请先使用 create 创建');
    }
    if (taskId !== undefined && taskId !== task.id) {
      throw new ToolError(`清单标识已过期（当前为 ${task.id}），请操作当前清单或先 view 查看`);
    }
    return task;
  }

  function formatOutput(task: TaskSnapshot, prefix: string) {
    const summary = summarizeTask(task);
    return {
      data: compactTask(task, currentRevision()),
      summary: `${prefix} · ${summary.label}`,
    };
  }

  const tool = defineTool({
    id: 'task.manage',
    title: '管理任务清单',
    terms: ['Task', '待办', '规划', '任务拆解', '进度', '分步骤', '计划'],
    description: '多步骤清单。action: create(title+steps)|update(按步骤ID改)|view|finish|cancel。简单问题免用。',
    effects: { network: false, writes: false },
    fields: {
      action: { type: 'string', maxLength: 16, description: 'create|update|view|finish|cancel' },
      taskId: { type: 'string', maxLength: 24, optional: true, description: '清单ID' },
      title: { type: 'string', maxLength: 80, optional: true, description: '任务名' },
      steps: { type: 'string', maxLength: 600, optional: true, description: '初始步骤，|分隔' },
      start: { type: 'string', maxLength: 24, optional: true, description: 'create填1..N或first；update仅填单个步骤ID(如s2)' },
      complete: { type: 'string', maxLength: 120, optional: true, description: '完成步骤ID，逗号分隔(如s1,s2)' },
      cancel: { type: 'string', maxLength: 120, optional: true, description: '取消步骤ID，逗号分隔' },
      add: { type: 'string', maxLength: 400, optional: true, description: '追加步骤，|分隔' },
      after: { type: 'string', maxLength: 24, optional: true, description: '插在该单个步骤ID后' },
      step: { type: 'string', maxLength: 24, optional: true, description: '改名单个未完成步骤ID' },
      text: { type: 'string', maxLength: 80, optional: true, description: '新步骤标题' },
      order: { type: 'string', maxLength: 200, optional: true, description: '重排全部步骤ID' },
      reason: { type: 'string', maxLength: 120, optional: true, description: '取消或结束说明' },
    },
    execute(input) {
      const action = input.action.trim();
      if (action === 'view') {
        const task = latest();
        if (!task) {
          return { data: { task: null, historyCount: 0 }, summary: '当前暂无任务清单' };
        }
        return {
          data: { ...compactTask(task, currentRevision()), historyCount: Math.max(0, history.length - 1) },
          summary: `当前清单 ${task.title} · ${summarizeTask(task).label}`,
        };
      }

      if (action === 'create') {
        const signature = mutationSignature(input);
        guardDuplicate(signature);
        const active = latest();
        if (active?.status === 'active') {
          throw new ToolError(`当前已有进行中的清单 ${active.id}（${active.title}），请先用 update 调整或用 cancel 取消后再新建`);
        }
        if (input.complete || input.cancel || input.add || input.after || input.step || input.text || input.order) {
          throw new ToolError('create 仅接受 title、steps 和可选的 start');
        }
        if (!input.title || !input.steps) {
          throw new ToolError('create 需要提供任务名称 title 和步骤列表 steps');
        }
        const title = checkText(input.title, 80, '任务名称');
        const titles = parseSteps(input.steps, maxInitialSteps);
        const startIdBase = nextStep;
        let startIndex = -1;
        if (input.start !== undefined) {
          const raw = input.start.trim().toLowerCase();
          if (raw === 'first') startIndex = 0;
          else if (/^[1-9]\d*$/.test(raw)) startIndex = Number(raw) - 1;
          else if (/^s([1-9]\d*)$/.test(raw)) startIndex = Number(raw.slice(1)) - startIdBase;
          if (startIndex < 0 || startIndex >= titles.length) {
            throw new ToolError(`start 需指定 1 到 ${titles.length} 之间的步骤序号或 first`);
          }
        }
        const steps: TaskStep[] = titles.map((stepTitle, idx) => ({
          id: 's' + (nextStep++),
          title: stepTitle,
          status: idx === startIndex ? 'in_progress' : 'pending',
        }));
        const created = cloneSnapshot({
          id: 't' + (nextTask++),
          title,
          status: 'active',
          version: 1,
          revision: currentRevision(),
          steps,
        });
        history.push(created);
        recordMutation(created, signature);
        emit();
        return formatOutput(created, `已创建清单 ${created.title}`);
      }

      if (action === 'update') {
        const signature = mutationSignature(input);
        guardDuplicate(signature);
        if (input.steps) {
          throw new ToolError('update 不接受 steps；请用 complete、start、cancel、add、step/text 或 order 做局部变更');
        }
        const current = requireActive(input.taskId);
        if (input.reason !== undefined) checkText(input.reason, 120, '说明');
        const hasMutation = input.title !== undefined || input.step !== undefined || input.text !== undefined ||
          input.add !== undefined || input.order !== undefined || input.cancel !== undefined ||
          input.complete !== undefined || input.start !== undefined;
        if (!hasMutation) throw new ToolError('update 至少需要提供一项步骤或标题变更');
        if ((input.step !== undefined) !== (input.text !== undefined)) {
          throw new ToolError('修改步骤标题需要同时提供 step 和 text');
        }
        if (input.after !== undefined && input.add === undefined) {
          throw new ToolError('after 必须与 add 一起使用');
        }

        // 在副本上校验并应用全部变更，失败时不破坏当前状态。
        let nextTitle = current.title;
        let draft: { id: string; title: string; status: TaskStepStatus }[] =
          current.steps.map((s) => ({ ...s }));
        let stepCounter = nextStep;
        const find = (id: string) => draft.find((s) => s.id === id);

        if (input.title !== undefined) {
          nextTitle = checkText(input.title, 80, '任务名称');
        }
        if (input.step !== undefined && input.text !== undefined) {
          const targetId = parseSingleId(input.step, 'step');
          const target = find(targetId);
          if (!target) throw new ToolError(`未找到步骤 ${targetId}`);
          if (target.status === 'cancelled') throw new ToolError(`步骤 ${targetId} 已取消，无法修改标题`);
          if (target.status === 'completed') throw new ToolError(`步骤 ${targetId} 已完成，不能直接修改标题；如需补充新工作，请用 add 添加新步骤`);
          target.title = checkText(input.text, 80, '步骤标题');
        }
        if (input.order !== undefined) {
          const ids = parseIds(input.order, 'order');
          if (ids.length !== draft.length || ids.some((id) => !find(id))) {
            throw new ToolError('order 必须包含且仅包含当前全部步骤 ID');
          }
          draft = ids.map((id) => find(id)!);
        }
        if (input.add !== undefined) {
          const added = parseSteps(input.add, maxStepsPerTask);
          if (draft.length + added.length > maxStepsPerTask) {
            throw new ToolError(`单个清单最多保留 ${maxStepsPerTask} 个步骤`);
          }
          const created = added.map((stepTitle) => ({
            id: 's' + (stepCounter++),
            title: stepTitle,
            status: 'pending' as TaskStepStatus,
          }));
          if (input.after !== undefined) {
            const afterId = parseSingleId(input.after, 'after');
            const pos = draft.findIndex((s) => s.id === afterId);
            if (pos < 0) throw new ToolError(`未找到步骤 ${afterId}`);
            draft.splice(pos + 1, 0, ...created);
          } else {
            draft.push(...created);
          }
        }

        const cancelIds = input.cancel !== undefined ? parseIds(input.cancel, 'cancel') : [];
        const completeIds = input.complete !== undefined ? parseIds(input.complete, 'complete') : [];
        const targetStart = input.start !== undefined ? parseSingleId(input.start, 'start') : undefined;

        for (const id of cancelIds) {
          if (completeIds.includes(id) || targetStart === id) {
            throw new ToolError(`步骤 ${id} 不能同时处于冲突状态`);
          }
        }
        if (targetStart && completeIds.includes(targetStart)) {
          throw new ToolError(`步骤 ${targetStart} 不能同时完成并设为进行中`);
        }

        for (const id of cancelIds) {
          const item = find(id);
          if (!item) throw new ToolError(`未找到步骤 ${id}`);
          if (item.status === 'completed') throw new ToolError(`步骤 ${id} 已完成，不能取消`);
          if (item.status === 'cancelled') throw new ToolError(`步骤 ${id} 已是取消状态`);
          item.status = 'cancelled';
        }
        for (const id of completeIds) {
          const item = find(id);
          if (!item) throw new ToolError(`未找到步骤 ${id}`);
          if (item.status === 'cancelled') throw new ToolError(`步骤 ${id} 已取消，无法标为完成`);
          if (item.status === 'completed') throw new ToolError(`步骤 ${id} 已是完成状态，无需重复更新`);
          item.status = 'completed';
        }
        if (targetStart) {
          const item = find(targetStart);
          if (!item) throw new ToolError(`未找到步骤 ${targetStart}`);
          if (item.status === 'completed' || item.status === 'cancelled') {
            throw new ToolError(`步骤 ${targetStart} 已结束，无法设为进行中`);
          }
          for (const step of draft) {
            if (step.status === 'in_progress' && step.id !== targetStart) step.status = 'pending';
          }
          item.status = 'in_progress';
        }

        const activeSteps = draft.filter((s) => s.status !== 'cancelled');
        const status: TaskStatus = activeSteps.length === 0
          ? 'cancelled'
          : activeSteps.every((s) => s.status === 'completed')
            ? 'completed'
            : 'active';

        nextStep = stepCounter;
        const updated = cloneSnapshot({
          id: current.id,
          title: nextTitle,
          status,
          version: current.version + 1,
          revision: currentRevision(),
          steps: draft,
        });
        history[history.length - 1] = updated;
        recordMutation(updated, signature);
        emit();
        return formatOutput(
          updated,
          status === 'completed' ? '已完成全部步骤' : status === 'cancelled' ? '清单已取消' : '已更新任务进度',
        );
      }

      if (action === 'finish') {
        const signature = mutationSignature(input);
        guardDuplicate(signature);
        const current = requireActive(input.taskId);
        if (input.steps || input.add || input.after || input.step || input.text || input.order || input.cancel || input.start) {
          throw new ToolError('finish 仅支持可选的 taskId、complete 和 reason');
        }
        const reason = input.reason !== undefined ? checkText(input.reason, 120, '结束说明') : undefined;
        const draft = current.steps.map((s) => ({ ...s }));
        if (input.complete !== undefined) {
          for (const id of parseIds(input.complete, 'complete')) {
            const item = draft.find((s) => s.id === id);
            if (!item) throw new ToolError(`未找到步骤 ${id}`);
            if (item.status === 'cancelled') throw new ToolError(`步骤 ${id} 已取消，无法标为完成`);
            if (item.status === 'completed') throw new ToolError(`步骤 ${id} 已是完成状态`);
            item.status = 'completed';
          }
        }
        // 不为未完成项自动补勾；仅取消进行中标记，保留真实待办。
        for (const step of draft) {
          if (step.status === 'in_progress') step.status = 'pending';
        }
        const activeSteps = draft.filter((s) => s.status !== 'cancelled');
        const allDone = activeSteps.length > 0 && activeSteps.every((s) => s.status === 'completed');
        const status: TaskStatus = activeSteps.length === 0 ? 'cancelled' : allDone ? 'completed' : 'active';
        const updated = cloneSnapshot({
          id: current.id,
          title: current.title,
          status,
          version: current.version + 1,
          revision: currentRevision(),
          steps: draft,
          ...(reason && { reason }),
        });
        history[history.length - 1] = updated;
        recordMutation(updated, signature);
        emit();
        const remaining = draft.filter((s) => s.status === 'pending').map((s) => s.id);
        return {
          data: {
            ...compactTask(updated, currentRevision()),
            ...(remaining.length && { unresolvedSteps: remaining }),
          },
          summary: status === 'completed'
            ? `任务已结项 · ${summarizeTask(updated).label}`
            : `已保留未结清进度 · ${summarizeTask(updated).label}`,
        };
      }

      if (action === 'cancel') {
        const signature = mutationSignature(input);
        guardDuplicate(signature);
        const current = requireActive(input.taskId);
        if (input.steps || input.add || input.after || input.step || input.text || input.order || input.complete || input.start || input.cancel) {
          throw new ToolError('action=cancel 用于取消整份清单，仅支持 taskId 和 reason；若只取消部分步骤请改用 action=update 并传 cancel=步骤ID');
        }
        const reason = input.reason !== undefined ? checkText(input.reason, 120, '取消说明') : undefined;
        const steps: TaskStep[] = current.steps.map((s) => ({
          ...s,
          status: s.status === 'in_progress' ? 'pending' : s.status,
        }));
        const cancelled = cloneSnapshot({
          id: current.id,
          title: current.title,
          status: 'cancelled',
          version: current.version + 1,
          revision: currentRevision(),
          steps,
          ...(reason && { reason }),
        });
        history[history.length - 1] = cancelled;
        recordMutation(cancelled, signature);
        emit();
        return formatOutput(cancelled, `已取消清单 ${cancelled.title}`);
      }

      throw new ToolError('无效 action，可选 create、update、view、finish 或 cancel');
    },
  });

  return {
    tool,
    current: latest,
    snapshots: () => history.map(cloneSnapshot),
    context(minimal = false) {
      const task = latest();
      return task ? (minimal ? minimalTask(task, currentRevision()) : compactTask(task, currentRevision())) : undefined;
    },
  };
}
