# 当前交接

更新于 2026-12-29 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

[CHAT-020 高强度思考在普通对话中提前超时](backlog.md#chat-020-高强度思考在普通对话中提前超时) 已在分支 `dev/chat-020`（基于 `dev/chat-019` 的 `60d291f`）完成超时策略调整、虚拟时钟回归与全量离线/桌面验证（`npm.cmd run check` 344/344、`npm.cmd run test:desktop` 通过），保留在[开发待办](backlog.md#chat-020-高强度思考在普通对话中提前超时)中待最终复审（未推送、未合并 `main`、未打标签、未发布）。未调用真实付费服务、未访问日常会话库。

## 开发基线

- 稳定源码为 [v0.0.8](https://github.com/jugugug/Haharness/releases/tag/v0.0.8)。
- [CHAT-018](completed.md#chat-018-桌面对话体验与前端精简)（`dev/chat-018`，产品代码 `fa9683c`、归档 `310e881`）与 [CHAT-019](completed.md#chat-019-联网与附件共存)（`dev/chat-019`，主体实现 `1e9feec` 及收尾修复与归档）均已验收归档，未合并 `main`、未发布。详细验收与已知边界分别见[CHAT-018 评估](../Haharness/docs/evaluation.md#chat-018-桌面对话体验与前端精简)与[CHAT-019 评估](../Haharness/docs/evaluation.md#chat-019-联网与附件共存)。
- [MEM-003](backlog.md#mem-003-记忆写入与模型职责) 和 [CHAT-017](backlog.md#chat-017-通用对话体验优化) 仍分别待验收，保留[此前对话评估](../Haharness/docs/evaluation.md#chat-017-通用对话体验优化阶段一请求检查与基线离线对照)。其他未排期工作见[待办](backlog.md)及[技术债](technical-debt.md)。
