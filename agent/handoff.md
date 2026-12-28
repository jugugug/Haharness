# 当前交接

更新于 2026-12-28 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

[MEM-001 Memory 3.0](completed.md#mem-001-memory-30) 与 [MEM-002 「关于你」用户简介重构](completed.md#mem-002-关于你用户简介重构) 均已在 `dev/memory-3` 完成开发、最终修复、离线/桌面回归与正式结项归档（未推送、未发布），详见[决定 0022](../Haharness/docs/decisions/0022-personalization.md)、[决定 0023](../Haharness/docs/decisions/0023-about-profile.md)与[评估记录](../Haharness/docs/evaluation.md#mem-002-关于你用户简介重构验收离线与模拟)。下一步可基于本分支进入 v0.1.0 对话体验优化专项：在获授权后使用 `node apps/chat/test/behavior.mjs --live --model=all`（`chat-6.0.0` / `memory-v4.0`，36 场景）评估真实 DeepSeek Flash / Pro 的简介维护质量、主动记忆选择与检索召回率，并在前端体验专项复核真机 150% 高缩放与原生中文输入法。

[CHAT-001 至 003](backlog.md#chat-001-隔轮追问图片时可能凭空回答) 仍待排期。[技术债](technical-debt.md) 中 TD-010 至 012 涉及公式朗读和实测台账。

## 开发基线

稳定源码为 main 上的 [v0.0.8](https://github.com/jugugug/Haharness/releases/tag/v0.0.8)，由 v0.0.6 直接升级。变更见[版本记录](../CHANGELOG.md#v008)，设计与验证见[开发计划](../Haharness/docs/roadmap.md)、[行为评估](../Haharness/docs/evaluation.md)和[任务归档](completed.md)。当前工作分支 `dev/memory-3` 在 v0.0.8 之上包含已正式结项归档的 [MEM-001 Memory 3.0](completed.md#mem-001-memory-30) 与 [MEM-002 「关于你」用户简介重构](completed.md#mem-002-关于你用户简介重构)（未推送、未发布）。

## 桌面复验

在内层 `Haharness/` 运行 `npm run check`（当前 **309/309** 与本地示例通过；`node apps/chat/test/behavior.mjs --offline --model=all` 在 `deepseek-flash` 与 `deepseek-v4-pro` 上分别 **36/36** 通过）。桌面改动再运行 `npm run test:desktop`（可选 `--memory` / `--account` / `--model` / `--vision` / `--media` / `--stage5` / `--round2` / `--round3` / `--recovery-order` 快速单跑专项），使用临时用户目录和模拟网络。手动启动只用 `npm run haharness`。不打开日常会话库，既往真实 DeepSeek 付费授权不跨轮沿用。

- [个性化与记忆专项桌面回归](../Haharness/apps/chat/test/memory-desktop.mjs)（`--memory` 与全量回归均覆盖）核验「个性化」页仅保留「关于你」与「自定义指令」两块：简洁空状态、多段可读用户简介展示（无条数/分类/来源/依据/容量参数与开发者预览）、全文编辑与保存/取消、用户编辑后 AI 继续补充新信息并保留用户纠正、清空影响范围确认与隔离、设置与聊天并发修改冲突一键刷新保稿、单份自然「关于用户」请求体核验（无 JSON 元数据与按需泄漏）、三开关独立边界、长简介展示、明暗主题、600×480 窄窗及重启持久化。
- [Harness 回归](../Haharness/apps/chat/test/running-revisions.test.ts)（14 组集成回归）与[Loop 单测](../Haharness/packages/loop/test/loop.test.ts)、[桌面操作回归](../Haharness/apps/chat/test/agent-desktop.mjs)、[外观回归](../Haharness/apps/chat/test/appearance.mjs)、[工作区回归](../Haharness/apps/chat/test/workspace.mjs)、[模型与思考回归](../Haharness/apps/chat/test/model-desktop.mjs)共同覆盖明暗主题、窄窗、长文定位、统一主输入框状态机与统一模型/思考设置控件、同任务资料复选框生命周期、独立队列三路隔离（含手动联网与独立模型/思考设置）、重新生成回滚终态与含文件/图片/引用的追加恢复卡（跨再次重生成、真实关闭重启、同名附件身份与精确顺序、旧版记录保守恢复）、无工具纯聊天隐藏执行日志、回答「更多（`···`）」诊断入口以及 `checkComposerStability` 零位移检查。
- 自动化验证基于 100% 缩放与合成输入法事件；150% 系统缩放、原生输入法及真实 DeepSeek 主动维护简介质量仍待人工/授权复核。
