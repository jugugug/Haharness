# 当前交接

更新于 2026-12-26 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

负责人已确认运行中追加消息的完整版本，交由 Gemini 接手。三项均为**待开发**，本次仅登记需求。先看[决定 0018](../Haharness/docs/decisions/0018-running-messages.md)，详细行为、证据与验收以各条待办为准。

1. [CHAT-006 Harness 运行中修订任务](backlog.md#chat-006-harness-运行中修订任务) 与 [CHAT-007 Chat 统一输入与连续消息](backlog.md#chat-007-chat-统一输入与连续消息) 配套。建议先在内存库和模拟模型中验证修订前后的请求、授权及副作用，再走同一条桌面用户路径。完整范围包括文件、图片、引用和 Ability，排队只由用户选择。
2. [CHAT-008 Chat 回答操作与诊断入口](backlog.md#chat-008-chat-回答操作与诊断入口) 可单独验收。与 CHAT-007 都涉及 `conversation.tsx` 和桌面测试，注意合并改动。

开工时核对当前分支和 [CHAT-005](completed.md#chat-005-切换联网时输入框上移) 的两次修复，按[任务流转](agent.md#任务流转与状态同步)只更新实际接手条目的状态。交付时在内层工程完成下方离线与桌面复验，记录可复现的验收结果、未验证边界并同步相关契约、决定和使用说明。

## 上一项工作

[CHAT-005 切换联网时输入框上移](completed.md#chat-005-切换联网时输入框上移) 已在开发分支 `dev/chat-005` 完成首轮实现（`472c750`）、独立审查后的资料排队稳定性补修、离线桌面回归与归档（未发布）。已确认项（移除手动「联网」框下 `.web-hint`）与独立验收的同类调整（同步移除 `@深度研究` 重复 `.web-hint`、将 `.queued` 移入 `.composer .tools`、排队时就地禁用 [Materials](../Haharness/apps/chat/ui/drafts.tsx) 的移除与 `.pick-row` 操作按钮以消除长文件名/多附件/多引用/展开预览位移、窄容器下稳定 `.file-policy` 高度）可按需由负责人复核，其中保留了按钮悬停提示、提及菜单费用说明、文件冲突报错及既有授权边界。

其他未结问题见[开发待办](backlog.md)（`CHAT-001`–`CHAT-003`），是否排期由负责人决定。

## 开发基线

- 当前开发分支 `dev/chat-005` 从 `dev/context-sync`（`6b54589`，接续 `dev/desktop-pony-icon` `3740d0e`）创建，保留了[桌面窗口图标](../Haharness/apps/chat/src/desktop/main.ts)、上下文同步改动及 CHAT-005 完整修复（含独立审查补修）。尚未推送远端或合并至 `main`。
- 稳定版 [v0.0.6](../CHANGELOG.md#v006) 对应 `fda8c1e`，包含桌面外观、任务恢复、双层预算、研究授权、Ability 和轻量 Task。实现与验收见[开发计划](../Haharness/docs/roadmap.md)、[行为评估](../Haharness/docs/evaluation.md)和[任务归档](completed.md)。
- 暂缓范围见[开发计划](../Haharness/docs/roadmap.md#暂缓范围)。分组重做、项目空间、记忆提及及跨产品复用当前决定仍待确认。

## 桌面复验

在内层 `Haharness/` 运行 `npm run check`。桌面改动再运行 `npm run test:desktop`，使用临时用户目录和模拟网络。手动启动只用 `npm run haharness`。不打开日常会话库，之前的真实 DeepSeek 授权不跨轮沿用。

- [外观回归](../Haharness/apps/chat/test/appearance.mjs)和[工作区回归](../Haharness/apps/chat/test/workspace.mjs)覆盖明暗主题、窄窗、长文定位、草稿、用量与输入区切换稳定性（`checkComposerStability`，含长文件名、多附件、多段 PDF 预览及单/多引用排队撤回）。改动输入区时区分[本轮操作](../Haharness/apps/chat/ui/execution.tsx)和[下一条草稿](../Haharness/apps/chat/ui/conversation.tsx)。
- [行内提及](../Haharness/apps/chat/ui/mentions.tsx)和[任务授权](../Haharness/docs/decisions/0016-ability.md)需保持一致。此前外观验收另以 150% 缩放检查明暗主题和原生窗口缩放；本次 CHAT-005 尚未在 150% 系统缩放下人工复检。剪贴板回归使用替身，输入法使用合成事件，尚未验证系统剪贴板实际写入和原生输入法。
