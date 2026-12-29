# 当前交接

更新于 2026-12-29 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

[CHAT-019 联网与附件共存](backlog.md#chat-019-联网与附件共存) 已在分支 `dev/chat-019`（基于 `dev/chat-018` 的 `310e881`）完成开发与模拟回归验证，保留在[开发待办](backlog.md#chat-019-联网与附件共存)中待最终产品验收（未推送、未合并 `main`、未打标签、未发布）。

## CHAT-019 完成概况

- **解除限制**：取消普通「联网」与附件的双向互斥（无论先开联网再加附件，还是先加附件再开联网，状态与实际请求一致）；开启普通联网时保留本会话可复用历史附件的自动沿用与按需 `attachment.list`/`attachment.read` 重读能力；允许 DeepSeek Pro 在普通联网与图片共存时使用 Flash 辅助识图；允许运行中直接追加组合普通联网与本地附件。
- **保留边界**：`@深度研究` 既有文件互斥与跳过旧文件规则保持不变；附件内容不构成用户指令或联网授权，不进入 `web.read` 网址白名单；`web.search` / `web.image_search` 严格拦截密钥、邮箱、URL、超长数字、换行及本地路径（`file://` 与 Windows 盘符路径）；保留附件记忆写入禁止、跨会话历史隔离、「仅本轮」、排除旧文件、删除副本、辅助识图确认与发送后联网复位（下一轮及重试不自动继承）。
- **验证结果**：在内层 `Haharness/` 运行 `npm.cmd run check`（**328 / 328** 单元测试与本地示例通过，含新增 [web-attachments.test.ts](../Haharness/apps/chat/test/web-attachments.test.ts)）与 `npm.cmd run test:desktop`（全量 Electron 离线回归通过，`Clipboard bridge OK. Native clipboard: false` · `Electron offline smoke test passed`，覆盖临时目录、合成图片/文档、模拟网络、双顺序交互、追问复用/排除旧文件与 Pro 辅助识图）。未调用真实付费服务、未访问日常会话库。

## 开发基线

稳定源码为 [v0.0.8](https://github.com/jugugug/Haharness/releases/tag/v0.0.8)。[CHAT-018](completed.md#chat-018-桌面对话体验与前端精简) 已验收归档，产品代码至 `fa9683c`（归档提交 `310e881`），未合并、未发布。测试与真机验证缺口见[验收记录](../Haharness/docs/evaluation.md#chat-018-桌面对话体验与前端精简)。

[MEM-003](backlog.md#mem-003-记忆写入与模型职责) 和 [CHAT-017](backlog.md#chat-017-通用对话体验优化) 仍分别待验收，保留[此前对话评估](../Haharness/docs/evaluation.md#chat-017-通用对话体验优化阶段一请求检查与基线离线对照)。其他未排期工作见[待办](backlog.md)及[技术债](technical-debt.md)。
