# 当前交接

更新于 2026-12-29 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

接手 [CHAT-019 联网与附件共存](backlog.md#chat-019-联网与附件共存)。从本地 `dev/chat-018` 的归档提交创建 `dev/chat-019`，保留尚未合入 `main` 的桌面改动。使用临时用户目录和模拟网络，不访问日常会话库，不调用真实付费服务。

## 开发基线

稳定源码为 [v0.0.8](https://github.com/jugugug/Haharness/releases/tag/v0.0.8)。[CHAT-018](completed.md#chat-018-桌面对话体验与前端精简) 已验收归档，产品代码至 `fa9683c`，未合并、未发布。测试与真机验证缺口见[验收记录](../Haharness/docs/evaluation.md#chat-018-桌面对话体验与前端精简)。

[MEM-003](backlog.md#mem-003-记忆写入与模型职责) 和 [CHAT-017](backlog.md#chat-017-通用对话体验优化) 仍分别待验收，保留[此前对话评估](../Haharness/docs/evaluation.md#chat-017-通用对话体验优化阶段一请求检查与基线离线对照)。其他未排期工作见[待办](backlog.md)及[技术债](technical-debt.md)。
