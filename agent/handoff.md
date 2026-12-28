# 当前交接

更新于 2026-12-28 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

**[MODEL-001](backlog.md#model-001-deepseek-api-接入与能力完善) 已完成五阶段真实 DeepSeek API 联调实测，待 Codex 独立复审**。了解背景与模块边界见[重构动机](../Haharness/docs/decisions/0019-discovery.md#为什么要重构)、[组件归属](../Haharness/docs/decisions/0020-components.md)和[主模型与 Agent 可用能力](../Haharness/docs/decisions/0021-deepseek.md)，按[专项计划管理](agent.md#专项计划管理)暂保留待办与计划，复审通过后由负责人确认是否归档结项。暂不接其他厂商。

- **起点**　`dev/harness-components` 在 `4c6ca9a` 之后已完成本轮授权的真实 DeepSeek API 全五阶段联调（实际消耗 **168/300** 次出站请求，余额 `9.46 → 9.00 CNY`，本轮授权已结束不延续）：登记 [TD-010](technical-debt.md#td-010-数学公式朗读仍会外发-latex-隐藏注释)（暂不改代码）、修复 [research-live.mjs](../Haharness/apps/chat/test/research-live.mjs) 独立 Search/Fetch 端点白名单、新增 [model-001-live.mjs](../Haharness/apps/chat/test/model-001-live.mjs) 全五阶段联调脚本，并在 `681cbe8` 之后按 Codex 复审完成测试脚本加固（进程内随机 AES-256-GCM 临时加密器、Task/pages/actions/思考/用量/KV Cache 报告字段与断言修复、时间戳防覆盖与 `--ledger`/`--budget` 多批次台账，新增 [model-001-live.test.ts](../Haharness/apps/chat/test/model-001-live.test.ts) 离线回归；生产代码与历史实测数据未改动）。全部改动仅本地提交，未推送、合并或发布。
- **当前推进路径**　生产代码与真实 DeepSeek API 全部五阶段接口一次兼容通过（含 `/models` `effort.supported_levels`、`/user/balance`、`Flash`/`Pro` 4 档思考与工具往返、原生与辅助识图、独立 Search/Fetch/图片搜索/OCR、TTS→ASR 闭环、JSON Output、Beta 前缀续写、KV Cache 命中及 `behavior.mjs --live` 22/22），交由 Codex 独立复审。关键入口：[deepseek/](../Haharness/packages/model/src/deepseek/)、[account.ts](../Haharness/apps/chat/src/desktop/account.ts)、[parse-local.ts](../Haharness/apps/chat/src/desktop/parse-local.ts)、[media-services.ts](../Haharness/apps/chat/src/desktop/media-services.ts)、[speech-text.ts](../Haharness/apps/chat/src/desktop/speech-text.ts) 与 [model-picker.tsx](../Haharness/apps/chat/ui/model-picker.tsx)。
- **前序结果**　[跨模块发现](../Haharness/docs/evaluation.md#跨模块发现验收)、[组件归属](../Haharness/docs/evaluation.md#harness-组件归属验收)与 [MODEL-001 阶段验收](../Haharness/docs/evaluation.md#model-001-阶段验收)均已留档。本轮 300 次 DeepSeek 联调授权已结束（168/300 次），后续真实调用需按[日常验证](delivery.md#日常验证)另行确认。
- **保留边界**　[CHAT-001 至 003](backlog.md#chat-001-隔轮追问图片时可能凭空回答)仍独立跟踪。遗忘时新增的关联检查无法追补过去已经删除的记忆。第二阶段调整模型与预算时一并修复 [TD-004 的多轮摘要超限](technical-debt.md#td-004-运行中追加的容量预检工具结果预估与最终请求的预算口径)。旧附件缺少标识的保守恢复与极端断电下 250 ms 刷盘窗口的限制仍在。

## 开发基线

- 较早的开发分支 `dev/chat-006-008` 从 `dev/chat-005`（`2458ec8`，保留[桌面窗口图标](../Haharness/apps/chat/src/desktop/main.ts)与 [CHAT-005](completed.md#chat-005-切换联网时输入框上移) 两次修复 `472c750`、`009275a`）创建，包含首轮交付（`23b33ca`）、第二轮复审登记（`4fa45bc`）、第二轮修复（`af470b6`）、第三轮修复（`f69d3d8`）与专项修复 `dac3514`。尚未推送远端或合并至 `main`。
- 稳定版 [v0.0.6](../CHANGELOG.md#v006) 对应 `fda8c1e`，包含桌面外观、任务恢复、双层预算、研究授权、Ability 和轻量 Task。实现与验收见[开发计划](../Haharness/docs/roadmap.md)、[行为评估](../Haharness/docs/evaluation.md)和[任务归档](completed.md)。
- 暂缓范围见[开发计划](../Haharness/docs/roadmap.md#暂缓范围)。分组重做、项目空间、记忆提及及跨产品复用当前决定仍待确认。

## 桌面复验

在内层 `Haharness/` 运行 `npm run check`（当前 **283/283** 与本地示例通过）。桌面改动再运行 `npm run test:desktop`（可选 `--account` / `--model` / `--vision` / `--media` / `--stage5` / `--round2` / `--round3` / `--recovery-order` 快速单跑专项），使用临时用户目录和模拟网络。手动启动只用 `npm run haharness`。不打开日常会话库，既往真实 DeepSeek 付费授权不跨轮沿用。

- [Harness 回归](../Haharness/apps/chat/test/running-revisions.test.ts)（14 组集成回归）与[Loop 单测](../Haharness/packages/loop/test/loop.test.ts)、[桌面操作回归](../Haharness/apps/chat/test/agent-desktop.mjs)、[外观回归](../Haharness/apps/chat/test/appearance.mjs)、[工作区回归](../Haharness/apps/chat/test/workspace.mjs)、[模型与思考回归](../Haharness/apps/chat/test/model-desktop.mjs)共同覆盖明暗主题、窄窗、长文定位、统一主输入框状态机与统一模型/思考设置控件、同任务资料复选框生命周期、独立队列三路隔离（含手动联网与独立模型/思考设置）、重新生成回滚终态与含文件/图片/引用的追加恢复卡（跨再次重生成、真实关闭重启、同名附件身份与精确顺序、旧版记录保守恢复）、无工具纯聊天隐藏执行日志、回答「更多（`···`）」诊断入口以及 `checkComposerStability` 零位移检查。
- 自动化验证基于 100% 缩放与合成输入法事件；150% 系统缩放与原生输入法仍待真机人工复核。
