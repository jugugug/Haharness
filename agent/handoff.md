# 当前交接

更新于 2026-12-27 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

当前分支 `dev/hacore-discovery` 从 `dev/chat-006-008` 的 `20e283d` 创建。前三阶段已完成，尚未合并、推送或发布。[CORE-001](completed.md#core-001-跨模块声明与发现) 在 `3700b49` 增加按类型发现，[CORE-002](completed.md#core-002-chat-迁移既有来源) 在 `56ffa43` 迁移现有来源，[CORE-003](completed.md#core-003-agent-按用途查找) 接入按用途查找。设计、控制边界和回退见[决定 0019](../Haharness/docs/decisions/0019-discovery.md)。

- 从 [Hacore 目录](../Haharness/packages/hacore/src/directory.ts)、[Chat 来源](../Haharness/apps/chat/src/desktop/sources.ts)和[任务筛选](../Haharness/packages/ability/src/session.ts)复核。新提供方接入时将实现放在其所属包中，向已经共享的契约声明。涉及新权限须明确外发和授权范围。
- [验收记录](../Haharness/docs/evaluation.md#跨模块发现验收)含离线、Electron 和真实 Flash 对照，真实请求共 114 次，未发送日常资料。本轮授权不延续。下一步由负责人决定是否进入 DeepSeek 专项。账户设置、模型选择、供应商新工具和真实网页验证未包含在前三阶段。

## 上一轮交接


[运行中追加消息第三轮及复审专项修复](completed.md#chat-013-重新生成回滚时误发队列或丢失追加)（第三轮 `f69d3d8` 处理 `CHAT-011`、`CHAT-013`、`CHAT-014`，随后针对 `f69d3d8` 独立复审发现的 `CHAT-013` 同名附件合并与顺序错乱完成专项修复）已在开发分支 `dev/chat-006-008` 完成失败复现、修复、全量离线回归（**192/192** + 本地示例）与全量 Electron 桌面回归（含真实关闭重启及旧版 SQLite 恢复验证），并同步归档至[已完成任务](completed.md)（未发布、未推送远端、未合并 `main`）。

1. 待负责人复核本次 `CHAT-013` 同名附件身份与顺序专项修复（及前三轮全部回归），并决定是否合并 `main` 或准备发布。
2. 未验证边界：桌面自动化基于模拟网络、100% 系统缩放与合成输入法事件；150% 系统缩放与原生中文输入法仍待真机人工抽检；`CHAT-013` 已覆盖优雅关闭重开与真实 Electron 重启，极端强杀/断电落在 250 ms 未刷盘窗口内仍受既有流式刷盘机制约束；旧版缺少 `attachment` 字段的多片段记录按保守策略逐段独立按原序恢复（不重排、不丢失，但不再猜测归并）。该轮未发起真实 DeepSeek 付费请求、未打开日常会话库。
3. 原有未结问题仍见[开发待办](backlog.md)（`CHAT-001`、`CHAT-002`、`CHAT-003`），不在本轮范围。

## 第三轮复审专项修复（CHAT-013 同名附件身份与顺序）

基于 `f69d3d8` 独立复审报告，先在 Electron 稳定复现 3 个同名文件移入草稿误合为 2 个且顺序错乱后完成专项修复：

- **底层身份与校验**：在 [protocol.ts](../Haharness/apps/chat/src/desktop/protocol.ts) 为 `Material` 新增可选内部随机 UUID 分组标识 `attachment?: string`（不泄露路径、不发送给模型），由 [drafts.tsx](../Haharness/apps/chat/ui/drafts.tsx) `payload()` 写入并在 [validate.ts](../Haharness/apps/chat/src/desktop/validate.ts) 严格模式校验为 UUID；同步放宽 [main.ts](../Haharness/apps/chat/src/desktop/main.ts) `clearRollback` 修订标识校验以兼容旧版非 UUID 修订 ID。
- **保序恢复与旧数据兼容**：在 [protocol.ts](../Haharness/apps/chat/src/desktop/protocol.ts) 抽出共享 `restoreRecoveredParts`（[main.tsx](../Haharness/apps/chat/ui/main.tsx) 复用），仅归并相邻且 `attachment` 与 `title` 相同的同文件多片段；不同 `attachment` 的同名文件/图片/相邻文件均独立保留原序；缺少 `attachment` 的旧记录按保守策略逐项独立按原序恢复，绝不按文件名或相邻位置静默合并或重排。

## 第三轮修复记录（CHAT-011、CHAT-013、CHAT-014）

基于第二轮 `af470b6` 及 Codex 独立审查报告，针对 3 个遗留问题先补失败复现测试、再完成根因修复与全量回归（其余 `CHAT-009`、`010`、`012`、`015`、`016` 维持已验收并通过全量回归）：

- **[CHAT-011](completed.md#chat-011-追加时取消可用会话资料仍发送旧文件)（会话资料选择生命周期）**：在 [protocol.ts](../Haharness/apps/chat/src/desktop/protocol.ts) 新增共享 `effectiveSkipFiles(user, reply)`，[attachments.ts](../Haharness/apps/chat/src/desktop/attachments.ts) 据此初始化 `sessionFilesAllowed`，修复取消复用后 `continue`、`resume`、`retry`、`regenerate` 及重开 SQLite 重新带入旧文件与开放 `attachment.*` 工具的问题；[main.tsx](../Haharness/apps/chat/ui/main.tsx)、[conversation.tsx](../Haharness/apps/chat/ui/conversation.tsx) 与 [drafts.tsx](../Haharness/apps/chat/ui/drafts.tsx) 在同一运行任务内保持用户最后一次明确的资料复选框状态，修复连续追加弹回勾选的问题，并保留独立新一轮提问的原始复用许可。
- **[CHAT-013](completed.md#chat-013-重新生成回滚时误发队列或丢失追加)（回滚恢复与输入完整性）**：修复全部三条数据丢失路径——① 恢复卡移入草稿通过 `restoreRecoveredParts` 完整还原文字、分组文件片段、图片与引用（默认新文件 `once: true`、不恢复联网/Ability/复用授权），并在卡片内提供资料/图片预览；② [conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) `prepare()` 延续既有未处理 `rolledBackRevisions`，再次成功重新生成不再丢弃恢复卡且不混入模型请求；③ [history.ts](../Haharness/apps/chat/src/desktop/history.ts) 重开恢复 `previous` 时通过 `mergeRolledBackRevisions` 合并并脱权保留重新生成期间已落库的追加内容，多次重开不重复、不自动发送。
- **[CHAT-014](completed.md#chat-014-新增研究能力时容量预检漏算)（等待授权/工具执行期间修订预检一致性）**：[Loop](../Haharness/packages/loop/src/index.ts) 新增可选 `onSteps` 回调实时暴露含待完成调用占位回执（采用与取消授权一致的拒批回执形态）的工作步骤快照；[tools.ts](../Haharness/apps/chat/src/desktop/tools.ts) 修正 `projectSteps` 短回执不被 `omitted` 反膨胀并兼容预览期同批次投影；[conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 接入 `onSteps` 与一致的 Tier-0 `previewStepBudget`，实现 `waiting_approval`（`@深度研究` 与纯文本）及异步 `calling_tool` 期间精确 **1 字符**临界一致性（`N_accept` 成功发出下一模型请求且 `0` 次 `CONTEXT_OVERFLOW`，`N_accept + 1` 原子拒收并保留原票据与权限）。

## 第二轮修复记录（CHAT-009 至 CHAT-016）

基于首轮 `23b33ca`（复审登记 `4fa45bc`）提交 `af470b6`，逐项先补失败复现测试、再修复并验收：

- **资料权限与隔离（[CHAT-009](completed.md#chat-009-删除附件后旧稿仍重发文件内容)、[CHAT-010](completed.md#chat-010-文件回答停止后自然续写丢失会话隔离)、[CHAT-011](completed.md#chat-011-追加时取消可用会话资料仍发送旧文件)）**：删除附件时为受影响 `revision.before` 标记 `beforeDetached` 并保留 `localOnly`，防止重新生成/重开/重试外发旧稿或恢复跨会话资格；自然续写 `unfinished` 与 `recall.*` 读取文件派生未完成记录均继承 `localOnly`；运行中 `skipFiles` 立即清空复用附件、隐藏 `attachment.*` 工具并屏蔽旧工具回执，不永久关闭原文件复用许可。
- **队列授权、回滚终态与容量预检（[CHAT-012](completed.md#chat-012-排队遗失联网选择并误带旧文件)、[CHAT-013](completed.md#chat-013-重新生成回滚时误发队列或丢失追加)、[CHAT-014](completed.md#chat-014-新增研究能力时容量预检漏算)）**：队列冻结手动 `web` 开关与旧文件排除规则并在发送前校验冲突；队列消费改为绑定具体 `runId` 与真实非回滚 `outcome`，重新生成回滚保留原完整回答与后续历史并将新增追加持久化到 `rolledBackRevisions` 供找回（与排队 A、草稿 C 三路隔离）；修订预检按生效后的系统提示、能力说明、工具目录、`minimalTask` 与既有工作步骤直接调用 `createBuilder()` 校验，超限原子拒绝且不中断原推理。
- **思考开关与纯聊天展示（[CHAT-015](completed.md#chat-015-追加时深度思考开关与实际请求不一致)、[CHAT-016](completed.md#chat-016-普通追加重复显示消息和内部执行信息)）**：运行中主框「深度思考」禁用并如实反映当前任务固定态（零位移），在 `QueueCard` 提供独立「深度思考」开关；无工具纯聊天修订不再渲染零调用 `.run-log` 与重复追加文案，保留连续气泡顺序与「更多（`···`）」诊断入口。

## 第一轮交付记录

[CHAT-006](completed.md#chat-006-harness-运行中修订任务)、[CHAT-007](completed.md#chat-007-chat-统一输入与连续消息) 与 [CHAT-008](completed.md#chat-008-chat-回答操作与诊断入口) 已在开发分支 `dev/chat-006-008`（`23b33ca`）完成首轮实现、182 项离线回归、Electron 桌面回归与真实 DeepSeek 实测（177/200 次出站请求），归档于[已完成任务](completed.md)（未发布）。

## 开发基线

- 当前分支的上游 `dev/chat-006-008` 从 `dev/chat-005`（`2458ec8`，保留[桌面窗口图标](../Haharness/apps/chat/src/desktop/main.ts)与 [CHAT-005](completed.md#chat-005-切换联网时输入框上移) 两次修复 `472c750`、`009275a`）创建，包含首轮交付（`23b33ca`）、第二轮复审登记（`4fa45bc`）、第二轮修复（`af470b6`）、第三轮修复（`f69d3d8`）与专项修复 `dac3514`。尚未推送远端或合并至 `main`。
- 稳定版 [v0.0.6](../CHANGELOG.md#v006) 对应 `fda8c1e`，包含桌面外观、任务恢复、双层预算、研究授权、Ability 和轻量 Task。实现与验收见[开发计划](../Haharness/docs/roadmap.md)、[行为评估](../Haharness/docs/evaluation.md)和[任务归档](completed.md)。
- 暂缓范围见[开发计划](../Haharness/docs/roadmap.md#暂缓范围)。分组重做、项目空间、记忆提及及跨产品复用当前决定仍待确认。

## 桌面复验

在内层 `Haharness/` 运行 `npm run check`（当前 **211/211** 与本地示例通过）。桌面改动再运行 `npm run test:desktop`（可选 `--round2` / `--round3` / `--recovery-order` 快速单跑专项），使用临时用户目录和模拟网络。手动启动只用 `npm run haharness`。不打开日常会话库，既往真实 DeepSeek 付费授权不跨轮沿用。

- [Harness 回归](../Haharness/apps/chat/test/running-revisions.test.ts)（14 组集成回归）与[Loop 单测](../Haharness/packages/loop/test/loop.test.ts)、[桌面操作回归](../Haharness/apps/chat/test/agent-desktop.mjs)、[外观回归](../Haharness/apps/chat/test/appearance.mjs)、[工作区回归](../Haharness/apps/chat/test/workspace.mjs)共同覆盖明暗主题、窄窗、长文定位、统一主输入框状态机、同任务资料复选框生命周期、独立队列三路隔离（含手动联网与独立深度思考）、重新生成回滚终态与含文件/图片/引用的追加恢复卡（跨再次重生成、真实关闭重启、同名附件身份与精确顺序、旧版记录保守恢复）、无工具纯聊天隐藏执行日志、回答「更多（`···`）」诊断入口以及 `checkComposerStability` 零位移检查。
- 自动化验证基于 100% 缩放与合成输入法事件；150% 系统缩放与原生输入法仍待真机人工复核。
