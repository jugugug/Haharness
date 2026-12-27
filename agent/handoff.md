# 当前交接

更新于 2026-12-27 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

当前分支 `dev/harness-components` 从 `dev/hacore-discovery` 的 `cc6bc4c` 创建。负责人确认的组件归属前五阶段已完成开发与验收，见 [CORE-004 至 008](completed.md#core-008-上下文与执行预算)。未合并、推送或发布。下一项由负责人决定。DeepSeek 账户设置、选模与思考强度、更多供应商能力及文档解析独立化均未进入本轮。原有 CHAT-001 至 003 仍在[待办](backlog.md)。

- 先读[决定 0020 的两轮示例](../Haharness/docs/decisions/0020-components.md)，再看[装配](../Haharness/apps/chat/src/desktop/sources.ts)、[任务绑定](../Haharness/apps/chat/src/desktop/tools.ts)与[预算](../Haharness/apps/chat/src/budget.ts)。Memory 管个人记忆和统一召回，Ability 管研究、申请和发现状态，Context 负责计量与压缩，Loop 负责运行控制与消耗。Chat 保留数据范围和产品授权。Hacore 接口不变，Chat 没有注册四个可选的 Memory 程序契约。
- [验收记录](../Haharness/docs/evaluation.md#harness-组件归属验收)含 10 组请求对照、离线和桌面结果、Flash 实测 176/500 次和一处模型附带计数偏差。已结束本轮实测，额度不跨轮沿用。仍需留意 [TD-004](technical-debt.md#td-004-运行中追加的容量预检工具结果预估与最终请求的预算口径) 的动态回执估算和旧宿主路径。
- 前序分支已完成[跨模块发现](../Haharness/docs/decisions/0019-discovery.md)和[连续消息修订](../Haharness/docs/decisions/0018-running-messages.md)，本分支包含这些未发布工作。历史提交与回归见[任务归档](completed.md)和[评估记录](../Haharness/docs/evaluation.md)。旧附件缺少标识的保守恢复与极端断电下 250 ms 刷盘窗口的限制仍在。

## 开发基线

- 较早的开发分支 `dev/chat-006-008` 从 `dev/chat-005`（`2458ec8`，保留[桌面窗口图标](../Haharness/apps/chat/src/desktop/main.ts)与 [CHAT-005](completed.md#chat-005-切换联网时输入框上移) 两次修复 `472c750`、`009275a`）创建，包含首轮交付（`23b33ca`）、第二轮复审登记（`4fa45bc`）、第二轮修复（`af470b6`）、第三轮修复（`f69d3d8`）与专项修复 `dac3514`。尚未推送远端或合并至 `main`。
- 稳定版 [v0.0.6](../CHANGELOG.md#v006) 对应 `fda8c1e`，包含桌面外观、任务恢复、双层预算、研究授权、Ability 和轻量 Task。实现与验收见[开发计划](../Haharness/docs/roadmap.md)、[行为评估](../Haharness/docs/evaluation.md)和[任务归档](completed.md)。
- 暂缓范围见[开发计划](../Haharness/docs/roadmap.md#暂缓范围)。分组重做、项目空间、记忆提及及跨产品复用当前决定仍待确认。

## 桌面复验

在内层 `Haharness/` 运行 `npm run check`（当前 **226/226** 与本地示例通过）。桌面改动再运行 `npm run test:desktop`（可选 `--round2` / `--round3` / `--recovery-order` 快速单跑专项），使用临时用户目录和模拟网络。手动启动只用 `npm run haharness`。不打开日常会话库，既往真实 DeepSeek 付费授权不跨轮沿用。

- [Harness 回归](../Haharness/apps/chat/test/running-revisions.test.ts)（14 组集成回归）与[Loop 单测](../Haharness/packages/loop/test/loop.test.ts)、[桌面操作回归](../Haharness/apps/chat/test/agent-desktop.mjs)、[外观回归](../Haharness/apps/chat/test/appearance.mjs)、[工作区回归](../Haharness/apps/chat/test/workspace.mjs)共同覆盖明暗主题、窄窗、长文定位、统一主输入框状态机、同任务资料复选框生命周期、独立队列三路隔离（含手动联网与独立深度思考）、重新生成回滚终态与含文件/图片/引用的追加恢复卡（跨再次重生成、真实关闭重启、同名附件身份与精确顺序、旧版记录保守恢复）、无工具纯聊天隐藏执行日志、回答「更多（`···`）」诊断入口以及 `checkComposerStability` 零位移检查。
- 自动化验证基于 100% 缩放与合成输入法事件；150% 系统缩放与原生输入法仍待真机人工复核。
