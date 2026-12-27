import { assemble, definePoint, type Directory, type RunContext, type Runtime, type Source } from '@haharness/hacore';
import { abilityDirectory, abilityPoint, createTaskManager, guidePoint, localOperationPoint, taskAbility, taskInstructions,
  toolset, webOperations, webTools, type TaskManager, type Tool, type Toolset } from '@haharness/ability';
import { lookupWeb } from '@haharness/model';
import { research, researchWorkspace as workspace } from '@haharness/ability';

// 每个任务绑定自己的工具与状态。目录只持有工厂，不持有会话、缓存或授权。
interface Bindings {
  memory: Toolset;
  recall: Toolset;
  files: Toolset;
  task: TaskManager;
  history: Toolset;
  web: Parameters<typeof webTools>;
  research: ReturnType<typeof workspace>;
  request: Tool;
}
interface Group {
  readonly order: number;
  readonly bind: (input: Bindings) => Toolset;
  readonly needsWeb?: boolean;
}
export const operations = definePoint<Group>('chat.operations', group => Object.freeze({ ...group }));
const planning = definePoint<{ create: typeof createTaskManager; instructions: string }>('chat.planning');
const studies = definePoint<typeof workspace>('chat.research');

const taskSource: Source = { id: 'ability.manage', install({ offer }) {
  offer(abilityPoint, taskAbility.id, taskAbility);
  offer(planning, taskAbility.id, Object.freeze({ create: createTaskManager, instructions: taskInstructions }));
  offer(operations, taskAbility.id, { order: 40, bind: ({ task }) => [task.tool] });
} };
const webSource: Source = { id: 'ability.web', install({ offer }) {
  for (const item of webOperations) offer(abilityPoint, item.id, item);
  offer(operations, 'web', { order: 60, needsWeb: true, bind: ({ web }) => webTools(...web) });
} };
const studySource: Source = { id: 'chat.research', install({ offer }) {
  offer(abilityPoint, research.id, research);
  offer(studies, research.id, workspace);
  offer(operations, research.id, { order: 70, needsWeb: true, bind: input => input.research.tools });
} };

// 保持既有模型工具次序，来源内部新增条目无需在菜单、预检或执行器逐个登记。
const localSource: Source = { id: 'chat.local', install({ offer }) {
  offer(guidePoint, 'chat.mention', {
    title: '在输入框提及能力',
    description: '在输入框键入 @ 后从候选中选中能力。粘贴同名文字不会授权。提及只在本次任务有效，可以只问用途。',
    terms: ['添加提及', '怎么选中', '粘贴', '授权', '操作指南', 'mention'],
  });
  offer(operations, 'memory', { order: 10, bind: input => input.memory });
  offer(operations, 'recall', { order: 20, bind: input => input.recall });
  offer(operations, 'attachments', { order: 30, bind: input => input.files });
} };
const historySource: Source = { id: 'chat.history', install({ offer }) {
  offer(operations, 'history', { order: 50, bind: input => input.history });
} };
const requestSource: Source = { id: 'chat.permissions', install({ offer }) {
  offer(operations, 'permissions', { order: 80, bind: input => [input.request] });
} };
export const chatSources: readonly Source[] = Object.freeze([
  localSource, historySource, webSource, studySource, taskSource, requestSource,
]);

// 兼容只注入调用视图的程序。装配目录也按 Conversations 实例隔离。
export type DiscoveryMode = 'search' | 'direct' | 'off';

export function chatModules(directory: Directory, core: RunContext, discovery: DiscoveryMode) {
  const groups = [...directory.all(operations)].sort((a, b) => a.value.order - b.value.order || a.id.localeCompare(b.id));
  const hasWeb = core.has(lookupWeb) && groups.some(group => group.id === 'web');
  const webIds = new Set(webOperations.map(item => item.id));
  const abilities = abilityDirectory(directory, item => hasWeb || !item.tools?.some(id => webIds.has(id)));
  const planners = directory.all(planning);
  const researchGroups = directory.all(studies);
  if (planners.length !== 1 || researchGroups.length !== 1) throw new Error('Chat 需要任务管理与研究来源');
  const enabled = groups.filter(group => hasWeb || !group.value.needsWeb);
  return {
    abilities, hasWeb, planner: planners[0]!.value, workspace: researchGroups[0]!.value,
    discovery, guides: directory.all(guidePoint), local: directory.all(localOperationPoint),
    bind(input: Bindings) {
      return toolset(...enabled.flatMap(group => group.value.bind(input)));
    },
  };
}
export type ChatModules = ReturnType<typeof chatModules>;

export function moduleResolver() {
  let defaults: Directory | undefined;
  return (runtime: Runtime | RunContext, discovery: DiscoveryMode = 'search') => {
    const core = 'core' in runtime ? runtime.core : runtime;
    const directory = 'core' in runtime ? runtime : defaults ??= assemble(chatSources);
    return { core, modules: chatModules(directory, core, discovery) };
  };
}
