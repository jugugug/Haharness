import { contextCounter } from '@haharness/context';
import { assemble, definePoint, type Directory, type RunContext, type Runtime, type Source } from '@haharness/hacore';
import { abilityDirectory, abilityPoint, createTaskManager, guidePoint, localOperationPoint, taskAbility, taskInstructions,
  toolset, webOperations, webTools, type TaskManager, type Tool, type Toolset } from '@haharness/ability';
import { inspectImage, lookupWeb, searchImages } from '@haharness/model';
import { research, researchWorkspace as workspace } from '@haharness/ability';

// 每个任务绑定自己的工具与状态。目录只持有工厂，不持有会话、缓存或授权。
interface Bindings {
  memory: Toolset;
  recall: Toolset;
  files: Toolset;
  vision: Toolset;
  task: TaskManager | undefined;
  history: Toolset;
  searchHistory: Tool;
  overview: Tool;
  web: Parameters<typeof webTools>;
  imageSearch: Toolset;
  research: ReturnType<typeof workspace> | undefined;
  request: Tool;
}
// 宿主对每组操作明确选择开放条件。提供方的名称和提及描述不产生授权。
interface Exposure {
  canAsk(): boolean;
  permits(id: string): boolean;
  personal(id: string): boolean;
  history(): boolean;
  recall(): boolean;
  attachments: boolean;
  vision: boolean;
  imageSearch: boolean;
  web(id: string): boolean;
}
interface Group {
  readonly visible: (scope: Exposure, id: string) => boolean;
  readonly order: number;
  readonly bind: (input: Bindings) => Toolset;
  readonly needsWeb?: boolean;
  readonly needsImageSearch?: boolean;
}
export const operations = definePoint<Group>('chat.operations', group => Object.freeze({ ...group }));
const planning = definePoint<{ create: typeof createTaskManager; instructions: string }>('chat.planning');
const studies = definePoint<typeof workspace>('chat.research');

const taskSource: Source = { id: 'ability.manage', install({ offer }) {
  offer(abilityPoint, taskAbility.id, taskAbility);
  offer(planning, taskAbility.id, Object.freeze({ create: createTaskManager, instructions: taskInstructions }));
  offer(operations, taskAbility.id, { order: 40, visible: () => true, bind: ({ task }) => task ? [task.tool] : [] });
} };
const webSource: Source = { id: 'ability.web', install({ offer }) {
  for (const item of webOperations) offer(abilityPoint, item.id, item);
  offer(operations, 'web', { order: 60, needsWeb: true, visible: (scope, id) => scope.web(id), bind: ({ web }) => webTools(...web) });
} };
const imageSearchSource: Source = { id: 'chat.imageSearch', install({ offer }) {
  offer(operations, 'imageSearch', { order: 65, needsImageSearch: true, visible: scope => scope.imageSearch, bind: ({ imageSearch }) => imageSearch });
} };
const studySource: Source = { id: 'ability.research', install({ offer }) {
  offer(abilityPoint, research.id, research);
  offer(studies, research.id, workspace);
  offer(operations, research.id, { order: 70, needsWeb: true,
    visible: (scope, id) => scope.permits(id), bind: input => input.research?.tools ?? [] });
} };

// 保持既有模型工具次序，来源内部新增条目无需在菜单、预检或执行器逐个登记。
const localSource: Source = { id: 'chat.local', install({ offer }) {
  offer(guidePoint, 'chat.mention', {
    title: '在输入框提及能力',
    description: '在输入框键入 @ 后从候选中选中能力。粘贴同名文字不会授权。提及只在本次任务有效，可以只问用途。',
    terms: ['添加提及', '怎么选中', '粘贴', '授权', '操作指南', 'mention'],
  });
  offer(operations, 'attachments', { order: 30, visible: scope => scope.attachments, bind: input => input.files });
} };
const memorySource: Source = { id: 'memory.personal', install({ offer }) {
  offer(operations, 'memory', { order: 10, visible: (scope, id) => scope.personal(id), bind: input => input.memory });
  offer(operations, 'recall', { order: 20, visible: scope => scope.recall(), bind: input => input.recall });
  offer(operations, 'overview', { order: 51, visible: scope => scope.history(), bind: input => [input.overview] });
} };
const historySource: Source = { id: 'chat.history', install({ offer }) {
  offer(operations, 'search', { order: 50, visible: scope => scope.history(), bind: input => [input.searchHistory] });
  offer(operations, 'history', { order: 52, visible: scope => scope.history(), bind: input => input.history });
} };
const visionSource: Source = { id: 'chat.vision', install({ offer }) {
  offer(operations, 'vision', { order: 35, visible: scope => scope.vision, bind: input => input.vision });
} };
const requestSource: Source = { id: 'ability.permissions', install({ offer }) {
  offer(operations, 'permissions', { order: 80, visible: scope => scope.canAsk(), bind: input => [input.request] });
} };
export const chatSources: readonly Source[] = Object.freeze([
  memorySource, localSource, visionSource, historySource, webSource, imageSearchSource, studySource, taskSource, requestSource,
]);

// 兼容只注入调用视图的程序。装配目录也按 Conversations 实例隔离。
export type DiscoveryMode = 'search' | 'direct' | 'off';

export function chatModules(directory: Directory, core: RunContext, discovery: DiscoveryMode) {
  const groups = [...directory.all(operations)].sort((a, b) => a.value.order - b.value.order || a.id.localeCompare(b.id));
  const hasWeb = core.has(lookupWeb) && groups.some(group => group.id === 'web');
  const hasImageSearch = core.has(searchImages) && groups.some(group => group.id === 'imageSearch');
  const hasVision = core.has(inspectImage) && groups.some(group => group.id === 'vision');
  const webIds = new Set(webOperations.map(item => item.id));
  const planner = directory.all(planning);
  const study = directory.all(studies);
  if (planner.length > 1 || study.length > 1) throw new Error('任务管理或研究来源重复');
  const abilities = abilityDirectory(directory, item => {
    if (item.id === taskAbility.id && !planner.length) return false;
    if (item.id === research.id && !study.length) return false;
    return hasWeb || !item.tools?.some(id => webIds.has(id));
  });
  const enabled = groups.filter(group => (hasWeb || !group.value.needsWeb) && (hasImageSearch || !group.value.needsImageSearch));
  return {
    counter: contextCounter(directory), abilities, hasWeb, hasImageSearch, hasVision, planner: planner[0]?.value, workspace: hasWeb ? study[0]?.value : undefined,
    discovery, guides: directory.all(guidePoint), local: directory.all(localOperationPoint),
    bind(input: Bindings) {
      const policies = new Map<string, Group['visible']>();
      const tools = toolset(...enabled.map(({ value }) => {
        const bound = value.bind(input);
        for (const tool of bound) policies.set(tool.id, value.visible);
        return bound;
      }));
      return { tools, visible: (scope: Exposure, id: string) => policies.get(id)?.(scope, id) ?? false };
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
