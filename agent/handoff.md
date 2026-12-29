# 当前交接

更新于 2026-12-29 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

[CHAT-020 高强度思考在普通对话中提前超时](completed.md#chat-020-高强度思考在普通对话中提前超时) 已在分支 `dev/chat-020`（基于 `dev/chat-019` 的 `60d291f`）完成超时策略调整、流式异常退出连接清理修复、虚拟时钟与本地模拟 HTTP 回归及全量离线/桌面验证，并按规范结项归档（未推送、未合并 `main`、未打标签、未发布）。下一项工作由项目负责人指定（待办中 [MEM-003](backlog.md#mem-003-记忆写入与模型职责) 与 [CHAT-017](backlog.md#chat-017-通用对话体验优化) 仍保留待验收）。

## 开发基线

- 稳定源码为 [v0.0.8](https://github.com/jugugug/Haharness/releases/tag/v0.0.8)。
- [CHAT-018](completed.md#chat-018-桌面对话体验与前端精简)（`dev/chat-018`，产品代码 `fa9683c`、归档 `310e881`）、[CHAT-019](completed.md#chat-019-联网与附件共存)（`dev/chat-019`，主体 `1e9feec`、归档 `908ce7e`）与 [CHAT-020](completed.md#chat-020-高强度思考在普通对话中提前超时)（`dev/chat-020`，主体 `ccc05cb` 及流式清理与归档）均已验收归档，未合并 `main`、未发布。详细验收与已知边界分别见 [CHAT-018 评估](../Haharness/docs/evaluation.md#chat-018-桌面对话体验与前端精简)、[CHAT-019 评估](../Haharness/docs/evaluation.md#chat-019-联网与附件共存) 与 [CHAT-020 评估](../Haharness/docs/evaluation.md#chat-020-高强度思考在普通对话中提前超时)。
- [MEM-003](backlog.md#mem-003-记忆写入与模型职责) 和 [CHAT-017](backlog.md#chat-017-通用对话体验优化) 仍分别待验收，保留[此前对话评估](../Haharness/docs/evaluation.md#chat-017-通用对话体验优化阶段一请求检查与基线离线对照)。其他未排期工作见[待办](backlog.md)及[技术债](technical-debt.md)。
