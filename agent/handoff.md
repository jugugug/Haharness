# 当前交接

更新于 2026-12-27 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

**交给 Gemini 接手 [MODEL-001](backlog.md#model-001-deepseek-api-接入与能力完善)**。先读[重构动机](../Haharness/docs/decisions/0019-discovery.md#为什么要重构)、[组件归属](../Haharness/docs/decisions/0020-components.md)和[主模型与 Agent 可用能力](../Haharness/docs/decisions/0021-deepseek.md)，再从待办的阶段表进入专项计划。按[专项计划管理](agent.md#专项计划管理)维护，先验收账户与凭据。暂不接其他厂商。

- **起点**　`dev/harness-components` 在 `592038f` 之后已完成 [MODEL-001](backlog.md#model-001-deepseek-api-接入与能力完善) 全部五个阶段的离线开发与 Electron 桌面回归验收：第一阶段（`7fe7ccd`）、第二阶段（`dae1266`，含 TD-004 修复）、第三阶段（`ba827c1`）、第四阶段（`5ec794b`）及第五阶段（语音 ASR/TTS、JSON Output、Beta 前缀续写与 KV Cache 统计）。均仅本地提交，未推送、合并或发布。
- **当前推进路径**　[MODEL-001](backlog.md#model-001-deepseek-api-接入与能力完善) 五阶段代码与模拟验收已齐备，等待负责人决定：① 另行授权费用预算并开展真实 DeepSeek API 实测；或 ② 确认离线验收结项，按[专项计划管理](agent.md#专项计划管理)将 MODEL-001 归档至[已完成任务](completed.md)并移除 `agent/plans/MODEL-001-deepseek.md`。模型实现位于 [deepseek/](../Haharness/packages/model/src/deepseek/)，桌面账户管理位于 [account.ts](../Haharness/apps/chat/src/desktop/account.ts)，宿主媒体与语音服务位于 [media-services.ts](../Haharness/apps/chat/src/desktop/media-services.ts)。
- **前序结果**　[跨模块发现](../Haharness/docs/evaluation.md#跨模块发现验收)与[组件归属](../Haharness/docs/evaluation.md#harness-组件归属验收)已验收，详见[归档](completed.md)。上轮 DeepSeek 实测已结束，176/500 次，授权不延续。真实调用按[日常验证](delivery.md#日常验证)另行确认。
- **保留边界**　[CHAT-001 至 003](backlog.md#chat-001-隔轮追问图片时可能凭空回答)仍独立跟踪。遗忘时新增的关联检查无法追补过去已经删除的记忆。第二阶段调整模型与预算时一并修复 [TD-004 的多轮摘要超限](technical-debt.md#td-004-运行中追加的容量预检工具结果预估与最终请求的预算口径)。旧附件缺少标识的保守恢复与极端断电下 250 ms 刷盘窗口的限制仍在。

## 开发基线

- 较早的开发分支 `dev/chat-006-008` 从 `dev/chat-005`（`2458ec8`，保留[桌面窗口图标](../Haharness/apps/chat/src/desktop/main.ts)与 [CHAT-005](completed.md#chat-005-切换联网时输入框上移) 两次修复 `472c750`、`009275a`）创建，包含首轮交付（`23b33ca`）、第二轮复审登记（`4fa45bc`）、第二轮修复（`af470b6`）、第三轮修复（`f69d3d8`）与专项修复 `dac3514`。尚未推送远端或合并至 `main`。
- 稳定版 [v0.0.6](../CHANGELOG.md#v006) 对应 `fda8c1e`，包含桌面外观、任务恢复、双层预算、研究授权、Ability 和轻量 Task。实现与验收见[开发计划](../Haharness/docs/roadmap.md)、[行为评估](../Haharness/docs/evaluation.md)和[任务归档](completed.md)。
- 暂缓范围见[开发计划](../Haharness/docs/roadmap.md#暂缓范围)。分组重做、项目空间、记忆提及及跨产品复用当前决定仍待确认。

## 桌面复验

在内层 `Haharness/` 运行 `npm run check`（当前 **272/272** 与本地示例通过）。桌面改动再运行 `npm run test:desktop`（可选 `--account` / `--model` / `--vision` / `--media` / `--stage5` / `--round2` / `--round3` / `--recovery-order` 快速单跑专项），使用临时用户目录和模拟网络。手动启动只用 `npm run haharness`。不打开日常会话库，既往真实 DeepSeek 付费授权不跨轮沿用。

- [Harness 回归](../Haharness/apps/chat/test/running-revisions.test.ts)（14 组集成回归）与[Loop 单测](../Haharness/packages/loop/test/loop.test.ts)、[桌面操作回归](../Haharness/apps/chat/test/agent-desktop.mjs)、[外观回归](../Haharness/apps/chat/test/appearance.mjs)、[工作区回归](../Haharness/apps/chat/test/workspace.mjs)共同覆盖明暗主题、窄窗、长文定位、统一主输入框状态机、同任务资料复选框生命周期、独立队列三路隔离（含手动联网与独立深度思考）、重新生成回滚终态与含文件/图片/引用的追加恢复卡（跨再次重生成、真实关闭重启、同名附件身份与精确顺序、旧版记录保守恢复）、无工具纯聊天隐藏执行日志、回答「更多（`···`）」诊断入口以及 `checkComposerStability` 零位移检查。
- 自动化验证基于 100% 缩放与合成输入法事件；150% 系统缩放与原生输入法仍待真机人工复核。
