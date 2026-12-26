# 当前交接

更新于 2026-12-26 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

负责人将 [CHAT-005 切换联网时输入框上移](backlog.md#chat-005-切换联网时输入框上移) 交给 Gemini 接手。本轮仅整理文档，桌面行为尚未修改。复现、代码入口、已确认范围、同类场景和验收要求见该条目。开工和验收时按[任务流转与状态同步](agent.md#任务流转与状态同步)更新记录。

## 开发基线

- 本次文档分支 `dev/context-sync` 从 `dev/desktop-pony-icon` 的 `3740d0e` 接续，保留了[桌面窗口图标](../Haharness/apps/chat/src/desktop/main.ts)改动。图标在 v0.0.6 之后提交。接手时先检查实际分支、最新提交和工作区，确认能看到 CHAT-005。
- 稳定版 [v0.0.6](../CHANGELOG.md#v006) 对应 `fda8c1e`，包含桌面外观、任务恢复、双层预算、研究授权、Ability 和轻量 Task。实现与验收见[开发计划](../Haharness/docs/roadmap.md)、[行为评估](../Haharness/docs/evaluation.md)和[任务归档](completed.md)。
- 其他未结问题见[开发待办](backlog.md)。暂缓范围见[开发计划](../Haharness/docs/roadmap.md#暂缓范围)。分组重做、项目空间、记忆提及及跨产品复用当前决定仍待确认。

## 桌面复验

在内层 `Haharness/` 运行 `npm run check`。桌面改动再运行 `npm run test:desktop`，使用临时用户目录和模拟网络。手动启动只用 `npm run haharness`。不打开日常会话库，之前的真实 DeepSeek 授权不跨轮沿用。

- [外观回归](../Haharness/apps/chat/test/appearance.mjs)和[工作区回归](../Haharness/apps/chat/test/workspace.mjs)覆盖明暗主题、窄窗、长文定位、草稿与用量。改动输入区时区分[本轮操作](../Haharness/apps/chat/ui/execution.tsx)和[下一条草稿](../Haharness/apps/chat/ui/conversation.tsx)。
- [行内提及](../Haharness/apps/chat/ui/mentions.tsx)和[任务授权](../Haharness/docs/decisions/0016-ability.md)需保持一致。此前外观验收另以 150% 缩放检查明暗主题和原生窗口缩放。剪贴板回归使用替身，输入法使用合成事件，尚未验证系统剪贴板实际写入和原生输入法。
