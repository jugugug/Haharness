# @haharness/ability

在宿主进程内发现可用对象、校验提及、管理任务权限和执行工具。Hacore 的 Capability 仍负责程序调用契约。参考 [0016](../../docs/decisions/0016-ability.md)。

多个来源共享 [abilityPoint](src/sources.ts)。用 `offer(abilityPoint, item.id, item)` 提交描述，宿主通过 `abilityDirectory(runtime, available)` 过滤缺失依赖，继续使用同一个 `discover` 和 `resolve`。动态目标查询只在需要时发生。提及菜单展示 20 条，任务授权按引用核验，申请集合独立于菜单分页。见 [Chat 装配](../../apps/chat/src/desktop/sources.ts)。

## Agent 按用途查找

任何被宿主选中的可信来源都能声明公开说明或本地只读工具。下例可放在拥有该功能的包中。

```ts
import type { Source } from '@haharness/hacore';
import { defineTool, guidePoint, localOperationPoint } from '@haharness/ability';

export const hall: Source = { id: 'hall', install({ offer }) {
  offer(guidePoint, 'hall.guide', { title: '寄存须知', description: '凭卡取物。' });
  offer(localOperationPoint, 'hall.color', {
    terms: ['寄存柜', '领物牌'],
    create: () => defineTool({
      id: 'hall.color', title: '查看寄存牌颜色', description: '查询展馆使用的寄存牌颜色',
      effects: { network: false, writes: false }, fields: {},
      execute: () => ({ data: '绿色', summary: '已查到颜色' }),
    }),
  });
} };
```

由宿主将来源加入 `assemble`。工具工厂每任务绑定一次，不能在绑定或查询中读取业务数据。需要动态限制时提供无副作用的 `available()`。工具可在定义中指定 `terms`，本地扩展的同名字段优先。公开文字可能经查找结果进入模型，禁止放入私有正文、内部路径或凭据。

[createFinder](src/agent.ts) 接收宿主过滤后的候选。按标题、用途词与说明本地排序，每次最多三项。模型能区分公开说明、可申请对象和已获准展示的工具。宿主必须对实际参数、授权与副作用再次判断。见 [Chat 用例](../../apps/chat/test/agent.test.ts)。

## 发现已有对象

宿主把已有管理器的本地描述查询交给 createDiscovery。管理器负责创建和移除对象。每次输入 @ 查询当前可用且声明了 mentionable 的条目。只开放 requestable 表示允许模型申请。未声明的标记默认关闭。发现时不读取正文或执行工具。

```ts
import { createDiscovery, mentionChoices, resolveMentions, taskGrants, toolSource,
  type Toolset } from '@haharness/ability';

function connect(readTools: () => Toolset) {
  const directory = createDiscovery(toolSource(readTools));
  return {
    search: (query: string) => mentionChoices(directory, query),
    send(text: string, id: string, offset: number) {
      const selection = resolveMentions(directory, text, [{id, offset}]);
      return taskGrants(directory.discover({ available: true }),
        selection.mentions.map(m => m.id), directory);
    },
  };
}
```

上例演示小型工具集合中的单个提及。真实应用逐一 resolve 用户所选 ID，再合入当前允许申请的项目，避免受列表分页限制。见 [任务授权](src/access.ts)。普通 Tool 可以在 defineTool 中声明 mentionable，toolSource 从 effects 读取联网标记并只授予该操作。其他对象由所属来源返回 Ability 描述，不要求实现 execute。

需要选择具体对象的来源可按需提供 targets.search 和 targets.resolve。查询时返回公开引用，选择后按引用复查。子项不继承父级工具范围，宿主需按完整引用检查访问。参阅[模拟来源](test/discovery.test.ts)。

## 工具定义和执行

```ts
import { createHacore } from '@haharness/hacore';
import { defineTool, toolset, createCatalog } from '@haharness/ability';

const count = defineTool({
  id: 'text.count', mentionable: true, title: '字数', description: '统计 Unicode 码点数',
  effects: { network: false, writes: false },
  fields: { text: { type: 'string', maxLength: 2000 } },
  execute({ text }) { return { data: [...text].length, summary: '已计数' }; },
});
const catalog = createCatalog(toolset(count), tool => !tool.effects.writes);
await catalog.execute(count.id, { text: '你好' }, {
  core: createHacore(), signal: new AbortController().signal,
});
```

- `defineTool` 用同一份扁平字段定义推导输入、生成 JSON Schema 并在调用时校验。目前支持非空字符串和范围整数，字段可声明 optional 和 description，拒绝额外参数。只装配可信实现，字段声明无法隔离第三方代码。
- `toolset` 合并工具和集合，拒绝重复 ID。按 `领域.动作` 命名，`catalog.list(group?)` 返回描述，`get` 和 `has` 查询当前可见项。
- 策略先判断初始可见范围，执行时携带校验过的参数再检查。可返回 allow、ask、deny，或布尔值。ask 由宿主提供 approve 回调，缺省拒绝，批准后复查。不要把工具特征当作授权证明。
- `execute` 返回 success、invalid、denied、unavailable 或 failed。可观察 requested、approval、started、completed、failed 和 cancelled 事件。默认 65 秒超时，外部取消向上传播。实现应响应 signal 并自行释放资源，超时停止等待不能撤销外部行为。
- data 应可序列化为 JSON，summary 和 sources 供本地展示。组合能力调用传入的 core.run。ToolError 仅用于可以公开的错误信息。webTools 按轮创建，接收可替换的查询函数，使用 nextOffset 翻页时复用本次摘要，网址范围及是否允许联网由宿主控制。

`effects.independent` 用于显式声明可独立执行的读取，默认不并发。`catalog.independent(id, args)` 校验写入标记、当前可见性、参数和实际授权。策略应只作判断，不在检查时产生副作用。调用时再次验证。等待批准后，宿主提供的 `beforeStart` 可阻止已暂停、改变或取消的操作继续。

## 任务授权

ToolBundle 声明 ID、标题、说明和操作 ID。taskGrants(entries, selected, directory) 接受本任务已核准的候选、用户所选 ID 和可选目录。传入目录可随时复查下架与范围变更。canAsk 判断能否申请，decide 写入一次允许或拒绝，grant 在运行中校验并授予用户明确新选中的可提及能力（保留模型拒绝记录，且不覆写已变更的既有授权），permits 检查已授权组合包含的操作。宿主验证选择并复查资源范围。createCatalog 默认保留初始可见集合，dynamic 允许每次查询重新筛选已装配的可信操作。若上下文提供 waiting，确认阶段由宿主管理等待和取消，执行超时从启动时起算。webTools 的可选第二个参数可为返回网址分配临时编号，解析与访问限制仍由宿主管理。

## Manage / Task

`manage/task`（[src/manage/task.ts](src/manage/task.ts)）为多步骤工作提供轻量任务清单，不依赖 Electron 或模型实现，可在离线环境中独立测试。参考 [0017](../../docs/decisions/0017-manage-task.md)。

- `taskAbility` 提供可被 `createDiscovery` 发现的公开描述（ID `manage.task`，标题 `Task`，说明含“任务”，不联网、不触发额外申请），`taskInstructions` 提供简短的模型使用说明。
- `createTaskManager({ initial?, revision?, onChange? })` 维护单次运行内的清单历史与当前快照，暴露 `tool`（`task.manage`）、`current()`、`snapshots()` 和面向上下文注入的 `context(minimal?)`（支持标准 `compactTask` 与高压降级 `minimalTask`，均保留任务名、步骤 ID、顺序与状态）。
- `task.manage` 沿用扁平工具参数，按 `action` 支持 `create`、`update`、`view`、`finish` 和 `cancel`：步骤拥有单调递增的稳定 ID（`s1`、`s2`…），取消或重排不重编号；`start` 在 `create` 接受 `1..N`/`first`，在 `update` 仅接受单个稳定步骤 ID；`step` 与 `after` 仅接受单个步骤 ID，拒绝多个标识或数字序号；`step+text` 仅允许修改 `pending`/`in_progress` 步骤，禁止修改 `completed`/`cancelled` 步骤，混合非法变更整体回滚。
- 同一修订下已有 `active` 清单时拒绝 `create` 覆盖，由模型显式 `update` 或 `cancel` 后重建；`update` 支持单次合并完成当前步并开始下一步，全部有效步骤完成时自动结项；`finish` 不自动补勾未完成项。`createTaskManager` 对 `create`/`update`/`finish`/`cancel` 提供按 `{taskId, version, revision}` 生效的连续重复提交拦截，不影响 `view` 读取、状态变化后的后续操作、用户修订及取消重建的新任务。
- `summarizeTask` 与 `normalizeTasks` 构成统一进度统计与旧版 `plans` 只读兼容边界，避免前后端重复计算进度。

## 每任务状态

- [taskAccess](src/access.ts) 提供 `tools.request`、申请说明和预览。宿主校验选择与网络限制，通过 `request` 返回接受和是否明确表态。只有明确拒绝才阻止本任务再次申请。实际执行复查可申请范围。
- [agentAccess](src/session.ts) 将目录与宿主可见性合成查询候选。任务修订清空命中和过期回执。宿主提供保留命名空间和当前开放策略。`select` 对可选工具调用 `room(候选描述, 预留字节数)`，宿主可用自身计数器试算并返回布尔值，旧宿主仍可返回剩余字节数。
- [researchWorkspace](src/research.ts) 提供 `deep_research` 的工作区和四个操作。宿主通过 `rememberPage` 交付已成功读取的摘要，用回调接收统计快照。核对仅证明摘录和已读摘要一致。工作区不联网，不持有聊天回答或数据库。

[独立示例与测试](test/session.test.ts) 覆盖相互隔离的工作区、拒绝与取消、发现结果过期。
