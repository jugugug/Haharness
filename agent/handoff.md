# 当前交接

更新于 2026-12-29 · [开发背景](context.md) · [开发待办](backlog.md) · [已完成任务](completed.md) · [协作与发布](delivery.md)

## 下一项工作

下一项为 [CHAT-018 桌面对话体验与前端精简](backlog.md#chat-018-桌面对话体验与前端精简)。在 `dev/chat-018` 接手，已从 `dev/chat-017` 的 `e282159` 建分支。先读[决定 0025](../Haharness/docs/decisions/0025-chat-focus.md)，再从待办进入五阶段计划。下方桌面复验记录描述改前行为，旧测试中要求展示日志、排队与恢复卡等断言按新决定更新。真实模型未授权。

前序 [MEM-003](backlog.md#mem-003-记忆写入与模型职责) 与 [CHAT-017](backlog.md#chat-017-通用对话体验优化) 已做离线复审，归档另行处理。本次保留 `chat-7.2.0` / `memory-v5.1` 的记忆与对话能力，详见[验收基线](../Haharness/docs/evaluation.md#mem-003-记忆写入与模型职责验收离线与模拟)。

## 对话评估基线

[CHAT-017 通用对话体验优化](backlog.md#chat-017-通用对话体验优化)（分支 `dev/chat-017`，经 MEM-003 升级至 `chat-7.2.0`）已完成第一至四阶段开发、评估脚本正式桌面上下文计量统一修正（`1eb43b9`）、全量离线与桌面回归，以及已授权的 **A1 + A2 真实 DeepSeek 双模型对照评测**（Flash / Pro，`thinkingEffort = off`，累计 133/160 次请求、账户实扣 `1.67 / 3.00 CNY`，完整报告位于 `Haharness/build/chat-017-live/CHAT-017-live-evaluation-report.md`，结论摘要已同步至[行为评估](../Haharness/docs/evaluation.md#chat-017-通用对话体验优化阶段一请求检查与基线离线对照)）。

缓存命中率的成因、跨轮语言偏好恢复与自然续写暂不展开。真机 150% 高缩放与原生中文输入法留给前端体验专项。

[CHAT-001 至 003](backlog.md#chat-001-隔轮追问图片时可能凭空回答) 仍待排期。[技术债](technical-debt.md) 中 TD-010 至 012 涉及公式朗读和实测台账。

## 开发基线

稳定源码为 main 上的 [v0.0.8](https://github.com/jugugug/Haharness/releases/tag/v0.0.8)。`dev/chat-017` 由 `dev/memory-3` 的 `2d10026` 创建，包含已归档的 [MEM-001](completed.md#mem-001-memory-30)、[MEM-002](completed.md#mem-002-关于你用户简介重构)、CHAT-017 离线与 A1+A2 实测交付以及 MEM-003 记忆写入与模型职责交付（均未推送、未合并 main、未发布）。从 main 重新切分支会遗漏上述提交。基线与对照见[行为评估](../Haharness/docs/evaluation.md#mem-003-记忆写入与模型职责验收离线与模拟)。

## 桌面复验

在内层 `Haharness/` 运行 `npm.cmd run check`（当前 **324/324** 与本地示例通过；`node apps/chat/test/behavior.mjs --offline --model=all` 在 `deepseek-flash` 与 `deepseek-v4-pro` 上分别 **42/42** 通过；`node apps/chat/test/conversation-baseline.mjs --model=all` 全量 12 步次 `badToolRefs` 为 **0**，长历史省略场景均保留方案二与约束）。桌面改动再运行 `npm.cmd run test:desktop`（当前全量回归 `1m7s` 通过，`Clipboard bridge OK. Native clipboard: false` · `Electron offline smoke test passed`），使用临时用户目录和模拟网络。手动启动只用 `npm run haharness`。不打开日常会话库，既往真实 DeepSeek 付费授权不跨轮沿用。

- [个性化与记忆专项桌面回归](../Haharness/apps/chat/test/memory-desktop.mjs)（`--memory` 与全量回归均覆盖）核验「个性化」页仅保留「关于你」与「自定义指令」两块：简洁空状态、多段可读用户简介展示（无条数/分类/来源/依据/容量参数与开发者预览）、全文编辑与保存/取消、开启自动了解时 AI 补充新信息并直接更新用户手填的职业与咖啡偏好（零弹窗）、清空影响范围确认与隔离、设置与聊天并发修改冲突一键刷新保稿、单份自然「关于用户」请求体核验（无 JSON 元数据与按需泄漏）、三开关独立边界、关闭自动了解拒绝普通陈述不落库、经确认框更新简介、把字句单条遗忘进入确认框并仅删展示条目、长简介展示、明暗主题、600×480 窄窗及重启持久化。
- [Harness 回归](../Haharness/apps/chat/test/running-revisions.test.ts)（14 组集成回归）与[Loop 单测](../Haharness/packages/loop/test/loop.test.ts)、[桌面操作回归](../Haharness/apps/chat/test/agent-desktop.mjs)、[外观回归](../Haharness/apps/chat/test/appearance.mjs)、[工作区回归](../Haharness/apps/chat/test/workspace.mjs)、[模型与思考回归](../Haharness/apps/chat/test/model-desktop.mjs)共同覆盖明暗主题、窄窗、长文定位、统一主输入框状态机与统一模型/思考设置控件、同任务资料复选框生命周期、独立队列三路隔离（含手动联网与独立模型/思考设置）、重新生成回滚终态与含文件/图片/引用的追加恢复卡（跨再次重生成、真实关闭重启、同名附件身份与精确顺序、旧版记录保守恢复）、无工具纯聊天隐藏执行日志、回答「更多（`···`）」诊断入口以及 `checkComposerStability` 零位移检查。
- 自动化验证基于 100% 缩放与合成输入法事件；150% 系统缩放、原生输入法及真实 DeepSeek 在 `chat-7.2.0` / `memory-v5.1` 下的语义概括、信息取舍与工具发现质量仍待人工/新授权复核。
