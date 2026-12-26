# 当前交接

更新于 2026-12-26 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

Gemini 接手[运行中追加消息第二轮修复](backlog.md#运行中追加消息第二轮修复)。复审基线 `dev/chat-006-008` 的 `23b33ca`。负责人已确认修复范围，CHAT-009 至 CHAT-016 均为待开发。先看待办中的共同验收与逐项复现，实际开工时按[任务流转](agent.md#任务流转与状态同步)更新接手条目。复审建议在高优先级问题修复并复验前暂缓合并。

1. 优先处理 [CHAT-009 至 011 资料使用边界](backlog.md#chat-009-删除附件后旧稿仍重发文件内容)及 [CHAT-012 至 013 排队和回滚](backlog.md#chat-012-排队遗失联网选择并误带旧文件)。CHAT-013 两个复现均须验收。
2. 继续处理 [CHAT-014 容量预检](backlog.md#chat-014-新增研究能力时容量预检漏算)、[CHAT-015 思考开关](backlog.md#chat-015-追加时深度思考开关与实际请求不一致)、[CHAT-016 普通追加展示](backlog.md#chat-016-普通追加重复显示消息和内部执行信息)。保留 CHAT-005、CHAT-008 回归。
3. 原有 CHAT-001 至 CHAT-003 不在本轮范围。首次验收与第二轮修复分别记录，逐项通过后归档并回注相关引用。

## 第一轮交付记录

[CHAT-006](completed.md#chat-006-harness-运行中修订任务)、[CHAT-007](completed.md#chat-007-chat-统一输入与连续消息) 与 [CHAT-008](completed.md#chat-008-chat-回答操作与诊断入口) 已在开发分支 `dev/chat-006-008` 完成实现、离线回归、Electron 桌面回归与真实 DeepSeek 实测（177/200 次出站请求），并按[任务流转](agent.md#任务流转与状态同步)归档至[已完成任务](completed.md)（未发布、未推送远端、未合并 `main`）。

- **[CHAT-006 Harness 运行中修订任务](completed.md#chat-006-harness-运行中修订任务)**：支持在运行中追加文字、文件片段、图片、引用与行内 Ability 提及（`@Task`、`@深度研究`），共用 [validate.ts](../Haharness/apps/chat/src/desktop/validate.ts) 校验并以累计容量与任务总预算替代 2,000 字 / 8 次硬上限；保存并按预算注入已展示旧稿 `before`；支持运行中动态授权（`taskGrants.grant`）、双向文件↔联网冲突拦截、修订取消确认不污染拒绝记录，以及停止后的自然续写；运行时指令升至 `chat-4.7.0`。
- **[CHAT-007 Chat 统一输入与连续消息](completed.md#chat-007-chat-统一输入与连续消息)**：移除输入框上方运行控制栏、暂停按钮与第二输入框，右下角按钮按空闲发送 / 运行中空框停止（Enter 不停止）/ 运行中编辑直接追加自动切换；独立单条 `.queue-card` 冻结排队项并释放主框继续追加，保持三路隔离与 [CHAT-005](completed.md#chat-005-切换联网时输入框上移) 零位移；按「原问题 → 已展示片段 → 用户追加 → 更新后的回答」呈现连续气泡时间线。
- **[CHAT-008 Chat 回答操作与诊断入口](completed.md#chat-008-chat-回答操作与诊断入口)**：正常回答底部统一为「复制回复」「重新生成」「更多操作（`···`）」，所有带 `run.id` 的已结束回答均可通过 `MoreMenu`（Portal 渲染 + 视口边界钳位）复制完整 `run_trace` 或降级复制脱敏摘要，旧版无 `run` 消息隐藏菜单，失败如实提示。

## 开发基线

- 当前开发分支 `dev/chat-006-008` 从 `dev/chat-005`（`2458ec8`，保留[桌面窗口图标](../Haharness/apps/chat/src/desktop/main.ts)与 [CHAT-005](completed.md#chat-005-切换联网时输入框上移) 两次修复 `472c750`、`009275a`）创建，包含 `CHAT-006`、`CHAT-007`、`CHAT-008` 的实现、测试与文档同步提交。尚未推送远端或合并至 `main`。
- 稳定版 [v0.0.6](../CHANGELOG.md#v006) 对应 `fda8c1e`，包含桌面外观、任务恢复、双层预算、研究授权、Ability 和轻量 Task。实现与验收见[开发计划](../Haharness/docs/roadmap.md)、[行为评估](../Haharness/docs/evaluation.md)和[任务归档](completed.md)。
- 暂缓范围见[开发计划](../Haharness/docs/roadmap.md#暂缓范围)。分组重做、项目空间、记忆提及及跨产品复用当前决定仍待确认。

## 桌面复验

在内层 `Haharness/` 运行 `npm run check`（当前 **182/182** 与本地示例通过）。桌面改动再运行 `npm run test:desktop`，使用临时用户目录和模拟网络。手动启动只用 `npm run haharness`。不打开日常会话库，之前的真实 DeepSeek 授权不跨轮沿用。

- [桌面操作回归](../Haharness/apps/chat/test/agent-desktop.mjs)、[外观回归](../Haharness/apps/chat/test/appearance.mjs)和[工作区回归](../Haharness/apps/chat/test/workspace.mjs)覆盖明暗主题、窄窗、长文定位、统一主输入框状态机、独立队列三路隔离、连续气泡时间线、回答「更多（`···`）」诊断入口（含过期/缺失降级与旧消息隐藏）以及 `checkComposerStability` 零位移检查。改动输入区时区分当前主草稿、独立排队快照和运行中任务（均在 [conversation.tsx](../Haharness/apps/chat/ui/conversation.tsx) 与 [main.tsx](../Haharness/apps/chat/ui/main.tsx) 协调）。
- [行内提及](../Haharness/apps/chat/ui/mentions.tsx)和[任务授权](../Haharness/docs/decisions/0016-ability.md)在首轮发送与运行中修订中共用校验与授权边界。自动化验证基于 100% 缩放、剪贴板替身（`Native clipboard: false`）与合成输入法事件；150% 系统缩放、系统剪贴板实际写入与原生输入法仍待真机人工复核。
