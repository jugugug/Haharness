# 当前交接

更新于 2026-12-26 · [背景](context.md) · [计划](../Haharness/docs/roadmap.md) · [发布规范](delivery.md)

## 轻量 Task · 当前（第二轮修复及 CHAT-004 已提交）

2026-12-26 已在 `dev/desktop-appearance` 本地完成[方案 B](../Haharness/docs/decisions/0017-manage-task.md)、[轻量 Task 计划](../Haharness/docs/task-plan.md)、Codex 独立审查后的第二轮 P0/P1/P2 修复及 [CHAT-004 收尾省略刚读取原文](backlog.md#chat-004-收尾时省略刚读取的原文) 修复，与桌面外观、可靠性、双层预算及 Ability 一并保存在开发提交 `07e1c68`。启动仍只用 `npm run haharness`。

- **Ability 归属**：新增 [manage/task.ts](../Haharness/packages/ability/src/manage/task.ts)（经 [index.ts](../Haharness/packages/ability/src/index.ts) 导出），提供 `taskAbility`（`@Task` / `任务`）、`taskInstructions`、`createTaskManager`、`summarizeTask`、`normalizeTasks`、`compactTask` 与紧凑降级表达 `minimalTask`。单一扁平工具 `task.manage` 支持 `create`/`update`/`view`/`finish`/`cancel`，步骤使用稳定 ID，支持同次完成当前步并开始下一步、全部有效步骤完成自动结项；同一修订存在 `active` 清单时拒绝覆盖建单，`finish` 不自动补勾待办。第二轮修复补齐：
  - **P1 已完成步骤禁止改名**：`update` 的 `step+text` 仅允许修改 `pending`/`in_progress` 步骤，禁止改写 `completed`/`cancelled` 步骤，混合非法变更整体回滚保持原子性。
  - **P1 动作级连续防重**：在 `createTaskManager` 内维护按 `{taskId, version, revision}` 作用域生效的连续变更防重，连续重复提交相同 `add`/`create`/`update`/`finish`/`cancel` 会被拦截并给出可继续工作的反馈，不影响 `view` 重复读取、实质性状态变化后的再次操作、用户修订或取消重建的新任务。
  - **P2 参数说明与单一 ID 校验一致**：明确区分 `start` 在 `create`（`1..N`/`first`）与 `update`（单个稳定步骤 ID）中的规则；`step`、`after`、`start`（`update`）均改用 `parseSingleId` 严格拒绝多个 ID 或数字序号，杜绝静默忽略。
- **Chat 集成与上下文保障（含 P0 与 CHAT-004 修复）**：[abilities.ts](../Haharness/apps/chat/src/desktop/abilities.ts) 接入 `taskAbility`；[tools.ts](../Haharness/apps/chat/src/desktop/tools.ts) 拆出旧 `task.plan`，取消 Task 独立固定调用次数上限，统一受现有 Loop 总预算与防重保护（重建不刷新预算）；[chat.ts](../Haharness/apps/chat/src/chat.ts) 将当前有效 `task` 标为必要上下文材料；[Loop](../Haharness/packages/loop/src/index.ts) 向 `projectSteps(steps, tools)` 传入本次实际提供的工具描述列表（收尾与总结恢复为空），[conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 的 `stepBudget(activeTools)` 仅按实际工具定义预留空间并交给 `projectSteps(steps, maxBytes)` 优先压缩可裁剪的工具历史（保留完整 `callId` 配对），避免收尾阶段因虚扣工具定义开销误删刚读取的资料；极限压力下支持 `shelf.fallback()` 与 `minimalTask` 降级，仍放不下时显式报 `CONTEXT_OVERFLOW` 绝不静默丢失当前 Task。[instructions.ts](../Haharness/apps/chat/src/desktop/instructions.ts) 版本 `chat-4.6.0`，[recall.ts](../Haharness/apps/chat/src/desktop/recall.ts) 与 [protocol.ts](../Haharness/apps/chat/src/desktop/protocol.ts) 经 `normalizeTasks` 统一兼容旧 `plans`。
- **桌面前端**：[mentions.tsx](../Haharness/apps/chat/ui/mentions.tsx) 与 [workspace.css](../Haharness/apps/chat/ui/workspace.css) 接入 `list-checks` 图标；[execution.tsx](../Haharness/apps/chat/ui/execution.tsx) 与 [execution.css](../Haharness/apps/chat/ui/execution.css) 在工具日志上方独立呈现可折叠 `TaskPanel`，用图标和文字区分已完成/进行中/待处理/已取消，完成后自动收起，停止/中断/取消/未结清在折叠行和展开区分别保留真实进度与简短原因（未结清标明“回答已结束，步骤未结清”，无工作动画）。
- **验证与实测**：
  - `npm run check`：**175/175** 离线测试 + `local-report` 示例通过（含第二轮 7 项 P0/P1/P2 回归及新增 2 项 `CHAT-004` 回归用例，见 [Loop 单测](../Haharness/packages/loop/test/loop.test.ts)、[Ability 任务测试](../Haharness/packages/ability/test/task.test.ts) 与 [Chat 任务测试](../Haharness/apps/chat/test/task.test.ts)）。
  - `npm run test:desktop`：Electron 桌面回归通过，覆盖 `@Task`/`@任务` 提及、纯文本防伪、明暗主题、600×480 窄窗、折叠不夺焦点、补充改道、停止区分与未结清 `0/3`，截图存于 `Haharness/build/task-running.png`、`Haharness/build/task-unresolved.png`、`Haharness/build/desktop-plan.png` 与 `Haharness/build/research-menu.png`。
  - 真实 DeepSeek 实测：第二轮修复后获授权 100 次请求，实耗 **54/100** 次跑完 [task-live.mjs](../Haharness/apps/chat/test/task-live.mjs) 全部 10 个场景（含 `long-context-multi` 长上下文压测与 `post-complete-add` 完成后追加步骤），全部场景 `missingTaskInPrompt = 0`、`CONTEXT_OVERFLOW = 0`、无重复步骤；6/10 零工具重试直接通过，另有 2 项（`steer-cancel-step`、`long-context-multi`）经 1 次参数校验拦截后自恢复结项，2 项（`natural-multi-fast`、`steer-cancel-rebuild`）如实保留未结清进度且正文结果准确（详见[评估记录](../Haharness/docs/evaluation.md#第二轮修复后真实模型复测--2026-12-26)）。本轮额度不跨轮沿用。
- **待跟进**：[CHAT-003](backlog.md#chat-003-研究计划进度与来源覆盖) 的 Web 来源覆盖与引用统计仍未排期。后续任务遵循[日常 Git 协作](delivery.md#日常-git-协作)。

## 版本与下一步

- v0.0.5 收录连续对话迭代。发布状态以 [Release](https://github.com/jugugug/Haharness/releases/tag/v0.0.5) 和同名标签为准。默认分支 main 展示最新发布，后续迭代另开开发分支。
- `dev/desktop-appearance` 基于 v0.0.5，桌面外观已在本地实现。负责人确认的视觉方向和工程适配见 [0012](../Haharness/docs/decisions/0012-desktop-appearance.md)。后续可在实际阅读时复核不同设备的字体和材质，品牌强调色仍待决定。
- [待办 CHAT-001](backlog.md) 跟踪隔轮图片追问。固定当前决定暂留 Chat，未来是否用于 Work 尚未决定。分组与项目空间、模型管理、Web 深挖、工具管理和 Dream 留待确认。
- 启动只用 `npm run haharness`。参阅 [0011](../Haharness/docs/decisions/0011-continuity.md) 和[架构](../Haharness/docs/architecture.md)。先前实测授权不得跨轮沿用。

- 本地分支已加入[任务可靠性](../Haharness/docs/decisions/0013-recovery.md)，未发版。看到工具成功而任务失败时先查「复制诊断信息」中的运行 ID、模型步号与错误代码，再看工具返回。重试会替换原回答，原运行在本地 run_trace 表单独保留。不要将真实聊天库用于回归。

## 代码路径

- [回答排版与折叠](../Haharness/apps/chat/ui/answers.tsx)在正文上方保留宋体文字目录，功能图标放在下方。折叠后从目录或搜索跳回长文时，[时间线](../Haharness/apps/chat/ui/conversation.tsx)需先暂停自动跟随，防止正文高度变化把阅读位置拉回底部。[用量面板](../Haharness/apps/chat/ui/context-info.tsx)位于输入框下方，保留各轮报告和来源跳转。新对话不显示建议入口和用量。
- [窗口](../Haharness/apps/chat/ui/main.tsx)与[侧栏](../Haharness/apps/chat/ui/sidebar.tsx)分别管理顶栏和导航。[基础样式](../Haharness/apps/chat/ui/style.css)集中定义字体和主题，输入、附件、补充、设置的样式分别见同目录的 `workspace.css`、`execution.css` 和 `memory.css`。外观阶段调整原生窗口按钮区域。可靠性阶段另增按运行编号读取诊断的 IPC 和手动恢复操作。
- [剪贴板](../Haharness/apps/chat/src/desktop/main.ts)只提供受限写入。[页面](../Haharness/apps/chat/ui/use-chat.ts)过滤迟到的开始和增量事件。[控制器](../Haharness/apps/chat/src/desktop/execution.ts)配合 [Loop](../Haharness/packages/loop/src/index.ts)使补充立即中断旧推理，保持已执行动作、防重和总预算。任务先结束时可将未发出的补充合并到现有草稿。
- [统一检索](../Haharness/apps/chat/src/desktop/recall-tools.ts)按许可组合三类来源，同时保留专用工具。[会话资料](../Haharness/apps/chat/src/desktop/attachments.ts)只允许当前会话中已发送且开启复用的片段。未标记的旧资料不默认复用。普通追问可以重新附带上一轮资料，更早片段由模型按需读取。验证关闭权限、编辑时间线和删除场景时，检查请求体及存储。
- [会话](../Haharness/apps/chat/src/desktop/conversations.ts)保存一个可替换的决定，按原文和来源校验。上次有效清单可进入背景，修订前清单标注过期供模型重评。[运行时指令](../Haharness/apps/chat/src/desktop/instructions.ts)版本 chat-4.6.0。模型仍可能漏查、漏存或误读，不能由单一示例推断稳定性。

## 复验

- 阅读改动已用 [workspace.mjs](../Haharness/apps/chat/test/workspace.mjs) 检查目录、图标、按轮查看上下文和摘录跳转。[appearance.mjs](../Haharness/apps/chat/test/appearance.mjs) 在窄窗停止长回复后，分别从折叠状态通过目录和搜索返回首节，并检查草稿。
- 此前外观阶段 `npm run check` 通过 120 项离线测试和本地示例。`npm run test:desktop` 使用真实 Electron、模拟网络和临时数据，新增[外观回归](../Haharness/apps/chat/test/appearance.mjs)。重点复核收放与调宽、设置切页、窄窗搜索、长回复和生成中同时补充、附带资料及停止。另以 150% 缩放检查明暗外观和原生窗口缩放。未打开日常会话库，未发起付费请求。剪贴板回归使用替身，未验证系统实际写入。
- v0.0.5 的[连续对话验收](../Haharness/docs/evaluation.md#连续对话验收)曾覆盖行为基线和连续对话，额外图片对照暴露了现有评分未覆盖的情况。隔轮指代仍需单独验收。

### 任务可靠性复验

- npm run check 最终 129/129。见[评估记录](../Haharness/docs/evaluation.md)和[恢复用例](../Haharness/apps/chat/test/recovery.test.ts)。真实模型共 84 次，后续不沿用授权。此阶段的单预算已由 0014 局部更新。
- 历史范围使用 recall.overview 和扩展的 history.list。按角色分页不改变默认的每会话最近一条。注意分离测试任务，否则正常组回答也会成为故障组候选。历史概括中引用编号可能偏多，检查正文阅读体验。独立诊断面板未排期。

### 双层预算复验

- [0014](../Haharness/docs/decisions/0014-revision-budget.md) 已在当前开发分支实现。普通任务每修订 8 步、12 次工具、1 次恢复、180 秒，整个任务 40 步（含恢复与中断）、60 次工具、5 次恢复、900 秒。旧方案的“整轮仅一次恢复”只适用于没有修订的任务。
- 最终 138 项离线及 Electron 回归通过。真实模型 6/6，包含实际用满 12 次工具后继续执行 4 次。详见[评估](../Haharness/docs/evaluation.md)。本轮共 41 次付费请求，后续不得沿用。排查先看 run_trace 的 rounds 和 trace.revision，applied 表示提交的补充条数，多条补充可能只产生一次修订。

### 行内提及与深度研究

早期实现见[决定 0015](../Haharness/docs/decisions/0015-research.md)。[行内编辑器](../Haharness/apps/chat/ui/mentions.tsx)通过主进程目录驱动，普通文字不可换取授权。[组合与研究记录](../Haharness/apps/chat/src/desktop/research.ts)沿用工具执行层与 Loop。切换会话、队列、停止、审批过期、重启失效都要保护。研究和普通任务共用同一个启动入口。

上一轮 npm run check 148/148。Electron 使用临时用户目录和模拟网络检查明暗主题、窄窗、光标处插入、退格、撤销、重启丢弃授权、粘贴、排队、批准和拒绝。真实测试累计 118/200，详见[评估](../Haharness/docs/evaluation.md)。授权不跨轮。待跟踪[CHAT-003](backlog.md#chat-003-研究计划进度与来源覆盖)。

### Ability 与按需使用 · 当前

本地未发布。先读[决定 0016](../Haharness/docs/decisions/0016-ability.md)。包名和工作区路径改为 [@haharness/ability](../Haharness/packages/ability/README.md)，旧安装需刷新依赖链接。本机已刷新，仍用 `npm run haharness`。Hacore 契约保持原样。

- [发现](../Haharness/packages/ability/src/discovery.ts)按需查询现有来源。[Chat 适配](../Haharness/apps/chat/src/desktop/abilities.ts)负责组合可提及项、可申请项和当前授权。[输入框](../Haharness/apps/chat/ui/mentions.tsx)只显示公开字段，发送只附 ID 和位置。草稿恢复、重试与历史不能复用旧授权。新增能力查[开发清单](development.md)。
- 菜单已提供深度研究和 Task。授权后可直接答，使用相关操作才出现研究统计。记忆提及留给负责人后续设计。本轮没有接入 Skill、MCP 或第三方扫描。
- `npm run check` 154 项通过，示例完成。`npm run test:desktop` 通过，覆盖明暗主题、窄窗、合成输入法事件、撤销、队列、重启、授权、拒绝和统计出现时机。模拟网络和剪贴板，未验证原生输入法或系统剪贴板写入。
- DeepSeek 含联网共 140/200 次，使用内存会话和公开 SQLite 文档，见[实测](../Haharness/docs/evaluation.md)。本轮额度不跨轮使用。仍需跟踪[CHAT-003](backlog.md#chat-003-研究计划进度与来源覆盖)。
