# 当前交接

更新于 2026-12-26 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

[运行中追加消息第二轮修复](completed.md#chat-009-删除附件后旧稿仍重发文件内容)（`CHAT-009` 至 `CHAT-016`）已在开发分支 `dev/chat-006-008` 完成复现用例补齐、修复、全量离线回归（**187/187** + 本地示例）与全量 Electron 桌面回归（含 5 张新增明暗/窄窗截图核查），并归档至[已完成任务](completed.md)（未发布、未推送远端、未合并 `main`）。

1. 待负责人复核第二轮修复（资料删除与自然续写隔离、运行中取消会话资料、排队联网冻结、重新生成回滚终态与追加找回、预检一致性、深度思考固定态与队列独立开关、无工具追加去冗余日志），并决定是否合并 `main` 或准备发布。
2. 未验证边界：桌面自动化基于模拟网络、100% 系统缩放与合成输入法事件；150% 系统缩放与原生中文输入法仍待真机人工抽检（本次 Electron 回归中系统原生剪贴板写回已验证 `Native clipboard: true`）。本轮未发起真实 DeepSeek 付费请求。
3. 原有未结问题仍见[开发待办](backlog.md)（`CHAT-001`、`CHAT-002`、`CHAT-003`），不在本轮范围。

## 第二轮修复记录（CHAT-009 至 CHAT-016）

基于首轮 `23b33ca`（复审登记 `4fa45bc`）逐项先补失败复现测试、再修复并验收：

- **资料权限与隔离（[CHAT-009](completed.md#chat-009-删除附件后旧稿仍重发文件内容)、[CHAT-010](completed.md#chat-010-文件回答停止后自然续写丢失会话隔离)、[CHAT-011](completed.md#chat-011-追加时取消可用会话资料仍发送旧文件)）**：删除附件时为受影响 `revision.before` 标记 `beforeDetached` 并保留 `localOnly`，防止重新生成/重开/重试外发旧稿或恢复跨会话资格；自然续写 `unfinished` 与 `recall.*` 读取文件派生未完成记录均继承 `localOnly`；运行中 `skipFiles` 立即清空复用附件、隐藏 `attachment.*` 工具并屏蔽旧工具回执，不永久关闭原文件复用许可。
- **队列授权、回滚终态与容量预检（[CHAT-012](completed.md#chat-012-排队遗失联网选择并误带旧文件)、[CHAT-013](completed.md#chat-013-重新生成回滚时误发队列或丢失追加)、[CHAT-014](completed.md#chat-014-新增研究能力时容量预检漏算)）**：队列冻结手动 `web` 开关与旧文件排除规则并在发送前校验冲突；队列消费改为绑定具体 `runId` 与真实非回滚 `outcome`，重新生成回滚保留原完整回答与后续历史并将新增追加持久化到 `rolledBackRevisions` 供找回（与排队 A、草稿 C 三路隔离）；修订预检按生效后的系统提示、能力说明、工具目录、`minimalTask` 与既有工作步骤直接调用 `createBuilder()` 校验，超限原子拒绝且不中断原推理。
- **思考开关与纯聊天展示（[CHAT-015](completed.md#chat-015-追加时深度思考开关与实际请求不一致)、[CHAT-016](completed.md#chat-016-普通追加重复显示消息和内部执行信息)）**：运行中主框「深度思考」禁用并如实反映当前任务固定态（零位移），在 `QueueCard` 提供独立「深度思考」开关；无工具纯聊天修订不再渲染零调用 `.run-log` 与重复追加文案，保留连续气泡顺序与「更多（`···`）」诊断入口。

## 第一轮交付记录

[CHAT-006](completed.md#chat-006-harness-运行中修订任务)、[CHAT-007](completed.md#chat-007-chat-统一输入与连续消息) 与 [CHAT-008](completed.md#chat-008-chat-回答操作与诊断入口) 已在开发分支 `dev/chat-006-008`（`23b33ca`）完成首轮实现、182 项离线回归、Electron 桌面回归与真实 DeepSeek 实测（177/200 次出站请求），归档于[已完成任务](completed.md)（未发布）。

## 开发基线

- 当前开发分支 `dev/chat-006-008` 从 `dev/chat-005`（`2458ec8`，保留[桌面窗口图标](../Haharness/apps/chat/src/desktop/main.ts)与 [CHAT-005](completed.md#chat-005-切换联网时输入框上移) 两次修复 `472c750`、`009275a`）创建，包含首轮交付（`23b33ca`）、第二轮复审登记（`4fa45bc`）与本次第二轮修复提交。尚未推送远端或合并至 `main`。
- 稳定版 [v0.0.6](../CHANGELOG.md#v006) 对应 `fda8c1e`，包含桌面外观、任务恢复、双层预算、研究授权、Ability 和轻量 Task。实现与验收见[开发计划](../Haharness/docs/roadmap.md)、[行为评估](../Haharness/docs/evaluation.md)和[任务归档](completed.md)。
- 暂缓范围见[开发计划](../Haharness/docs/roadmap.md#暂缓范围)。分组重做、项目空间、记忆提及及跨产品复用当前决定仍待确认。

## 桌面复验

在内层 `Haharness/` 运行 `npm run check`（当前 **187/187** 与本地示例通过）。桌面改动再运行 `npm run test:desktop`（可选 `--round2` 快速单跑第二轮专项），使用临时用户目录和模拟网络。手动启动只用 `npm run haharness`。不打开日常会话库，既往真实 DeepSeek 付费授权不跨轮沿用。

- [Harness 回归](../Haharness/apps/chat/test/running-revisions.test.ts)（10 组集成回归）与[桌面操作回归](../Haharness/apps/chat/test/agent-desktop.mjs)、[外观回归](../Haharness/apps/chat/test/appearance.mjs)、[工作区回归](../Haharness/apps/chat/test/workspace.mjs)共同覆盖明暗主题、窄窗、长文定位、统一主输入框状态机、独立队列三路隔离（含手动联网与独立深度思考）、重新生成回滚终态与追加恢复卡、无工具纯聊天隐藏执行日志、回答「更多（`···`）」诊断入口以及 `checkComposerStability` 零位移检查。
- 自动化验证基于 100% 缩放与合成输入法事件；150% 系统缩放与原生输入法仍待真机人工复核。
