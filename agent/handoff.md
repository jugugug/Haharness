# 当前交接

更新于 2026-12-26 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

[CHAT-006](completed.md#chat-006-harness-运行中修订任务)、[CHAT-007](completed.md#chat-007-chat-统一输入与连续消息) 与 [CHAT-008](completed.md#chat-008-chat-回答操作与诊断入口) 已在开发分支 `dev/chat-006-008` 完成实现、离线回归、Electron 桌面回归与真实 DeepSeek 实测（177/200 次出站请求），并按[任务流转](agent.md#任务流转与状态同步)归档至[已完成任务](completed.md)（未发布、未推送远端、未合并 `main`）。

1. 待负责人复核本次桌面交互（统一主输入框、显式独立队列、连续气泡时间线与「更多 `···`」诊断入口），并按需进行真机人工抽检（系统剪贴板实写、150% 系统缩放、原生中文输入法）。
2. 其他未结问题见[开发待办](backlog.md)（`CHAT-001` 隔轮图片指代、`CHAT-002` 历史引用过密、`CHAT-003` 网页来源覆盖与引用统计），是否排期或准备下一版本发布由负责人决定。

## 上一项工作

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
