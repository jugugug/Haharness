# 已完成任务

[开发待办](backlog.md) · [任务流转规范](agent.md#任务流转与状态同步) · [版本记录](../CHANGELOG.md)

这里保存已完成开发并通过验收的任务。按开发完成时间归档，发布后补版本。历史验证结果只适用于当时的代码与测试范围。

## CHAT-020 高强度思考在普通对话中提前超时

**已完成 · 2026-12-29 · [v0.1.0](../CHANGELOG.md#v010)（`dev/chat-020`）**　基线 `c4b25c9` / `60d291f` 中，普通对话选用高/最高思考档（如 Pro `max` + 普通联网）执行多步推理或长流式回答时，同时受限于 Loop 单次要求 180 秒上限与 DeepSeek 流式 180 秒固定总超时（虚拟时钟复现：首次推理 100 秒 + 搜索 + 二次推理 79 秒成功、81 秒报「当前要求执行超时，可继续任务」）。本项在复用既有计时、取消与双层预算机制的前提下完成超时策略调整与流式连接清理修复，不涉及自动思考或模型/思考交互改动。

- **高/最高思考档超时策略**（`ccc05cb`）　① [budget.ts](../Haharness/apps/chat/src/budget.ts) 与 [chat.ts](../Haharness/apps/chat/src/chat.ts) 将普通对话 `high` / `max` 思考档单次用户要求执行上限调整为 600 秒（10 分钟），沿用任务累计 900 秒（15 分钟）硬上限，关闭/低档保持 180 秒、深度研究独立预算（1,200 秒 / 2,700 秒）不变；② [transport.ts](../Haharness/packages/model/src/deepseek/transport.ts)、[deepseek/chat.ts](../Haharness/packages/model/src/deepseek/chat.ts)、[functions.ts](../Haharness/packages/model/src/functions.ts) 与 [sse.ts](../Haharness/packages/model/src/sse.ts) 将 `high` / `max` 思考档的 DeepSeek 流式请求改为连续 180 秒无有效进展（非空白推理、正文或工具调用增量）才判定 `MODEL_TIMEOUT`，空包与保活不续期，进展不刷新当前要求和任务总时限，关闭/低档及非流式保持原固定总超时，用户停止立即生效。同步更新 [model README](../Haharness/packages/model/README.md) 与 [决定 0014](../Haharness/docs/decisions/0014-revision-budget.md)。
- **流式异常提前退出连接清理修复**（本结项提交）　修复复审发现的 [sse.ts](../Haharness/packages/model/src/sse.ts) 回归：显式 `getReader()` 在解析异常或提前退出（`!finished`）时于 `finally` 非阻塞取消底层尚未结束的响应流并释放 `reader` 锁，吸收清理异常且不阻塞自动重试/用户停止、不掩盖原始错误。本地模拟 HTTP 服务复现对照由修复前重试期间旧连接持续收心跳（`req1ClosedBeforeReq2Finished: false`、`11` 次心跳）改善为立即关闭（`req1ClosedBeforeReq2Finished: true`、`0` 次心跳）。
- **验收与已知边界**　详见[评估记录](../Haharness/docs/evaluation.md#chat-020-高强度思考在普通对话中提前超时)、[stream.test.ts](../Haharness/packages/model/test/stream.test.ts) 与 [thinking-timeout.test.ts](../Haharness/apps/chat/test/thinking-timeout.test.ts)。离线 `npm.cmd run check` **346 / 346** 与本地示例通过，`npm.cmd run test:desktop` 全量 Electron 回归通过（`2m46s`）。全部验证使用临时库、本地模拟 HTTP 服务、模拟流式响应与虚拟时钟，未调用真实付费模型、未访问日常会话库；600 秒 / 180 秒参数为现行工程取值，真实长思考分布留待后续观察。

## CHAT-019 联网与附件共存

**已完成 · 2026-12-29 · [v0.1.0](../CHANGELOG.md#v010)（`dev/chat-019`）**　基线 `fa9683c` / `310e881` 中普通「联网」与本地附件双向互斥，新附件会关闭普通联网，联网追问则排除旧附件并隐藏重读工具。本项遵循“主模型负责理解语义和工具决策，宿主负责权限、执行与数据安全”的边界，解除普通联网与附件的互斥限制，并完成收尾复审与真实 DeepSeek 联网链路验收。操作见[使用指南](../Haharness/docs/usage.md#文件与语音)。

- **解除普通联网与附件互斥**（`1e9feec`）　在[输入框](../Haharness/apps/chat/ui/conversation.tsx)、[主窗口](../Haharness/apps/chat/ui/main.tsx)、[对话运行时](../Haharness/apps/chat/src/desktop/conversations.ts)、[输入校验](../Haharness/apps/chat/src/desktop/validate.ts)与[工具权限](../Haharness/apps/chat/src/desktop/tools.ts)移除普通「联网」与附件之间的双向互斥和禁用状态，支持先开联网再加附件或先加附件再开联网；开启普通联网时保留本会话可复用历史附件自动沿用与 `attachment.list`/`attachment.read` 按需重读，支持 DeepSeek Pro 在普通联网与图片共存时使用 Flash 辅助识图，支持运行中直接追加组合普通联网与本地附件。保留 `@深度研究` 的既有文件互斥、附件记忆写入限制、跨会话历史隔离、「仅本轮」、排除旧文件、删除副本、辅助识图确认与发送后联网复位。
- **收尾修复与真实联网链路验收**（本结项提交）　① 修正[工具权限](../Haharness/apps/chat/src/desktop/tools.ts)中 `web.search` / `web.image_search` 的 Windows 盘符路径校验前缀（`(?:^|[^a-z0-9])[a-z]:[\\/]`），拦截 `文件路径：C:\...`、`path=C:\...` 等带前缀本地路径且不误伤正常公开检索词；② 在[工具边界](../Haharness/apps/chat/src/desktop/tools.ts)将联网工具底层已知 `ModelError`（鉴权、余额、限流、服务异常、网络、超时、协议格式、空正文等）按错误码映射为安全可读的中文 `ToolError`（不透传原始异常、密钥、堆栈或响应正文，未知异常继续兜底「工具执行失败」），并将[网页工具](../Haharness/packages/ability/src/web.ts)空抓取来源转为明确 `ToolError`；③ 修复真实 DeepSeek 联网链路复现的载荷超限缺陷：在 [web.ts](../Haharness/packages/ability/src/web.ts) 与 [tools.ts](../Haharness/apps/chat/src/desktop/tools.ts) 裁剪单页摘要元数据并实施 6,000 字节上限保护，避免 6 条含长摘要的真实搜索结果超过 `boundedLoop` 的 8,192 字节上限（及并行两次调用触发 14,000 字节投影折叠），同时保留 `result.text` 全文分页能力。
- **验收与已知边界**　详见[评估记录](../Haharness/docs/evaluation.md#chat-019-联网与附件共存)与[回归测试](../Haharness/apps/chat/test/web-attachments.test.ts)。离线 `npm.cmd run check` **331/331** 与本地示例通过，`npm.cmd run test:desktop` 全量 Electron 回归通过；受控真实 DeepSeek 联网验收累计发出 **10/10** 次外部请求（余额实测 `5.54 → 5.54 CNY`，花费 `0.00 CNY`，低于 `0.50 CNY` 预算），独立搜索/以文搜图/网页抓取与修复后的 Chat 正式工具执行链路（模拟主模型驱动真实 `web.search` / `web.image_search` / `web.read`）全部返回 HTTP 200 与 `success`。真实付费主模型的多轮工具选择质量及隔轮自然指代取图仍与 [CHAT-001](backlog.md#chat-001-隔轮追问图片时可能凭空回答) 分开验收。

## CHAT-018 桌面对话体验与前端精简

**已完成 · 2026-12-29 · [v0.1.0](../CHANGELOG.md#v010)（`dev/chat-018`）**　初始版本 `693a47c` 的短回答周围布满工具、进度、记忆和用量信息，输入区同时承担文件选段、复用和排队操作。按[决定 0025](../Haharness/docs/decisions/0025-chat-focus.md)完成五阶段开发，负责人已验收。操作见[使用指南](../Haharness/docs/usage.md)。

- **对话与反馈**（`0bed58d`）　[回答与来源](../Haharness/apps/chat/ui/conversation.tsx)只保留正文、可核实的来源及必要反馈。工具过程、任务清单、记忆更新通知、统计与诊断退出界面。保留授权、停止、失败和防重复操作反馈。
- **输入与消息**（`95668b1`）　[主窗口](../Haharness/apps/chat/ui/main.tsx)移除独立排队、固定决定、选中文字引用和重新生成中断后的追加恢复卡。保留普通草稿、直接追加、复制、重试及旧会话读取。加号菜单与 `@` 提及不变。
- **文件与语音**（`1f1f884`）　[附件](../Haharness/apps/chat/ui/drafts.tsx)采用图片缩略图、文件卡和按需预览，移除常驻选段及独立 OCR、以图搜图入口。保留复用控制、语音、朗读及外发和费用确认。旧的联网互斥已由 [CHAT-019](#chat-019-联网与附件共存) 解除。
- **模型与管理**（`797b36d`）　[模型选择器](../Haharness/apps/chat/ui/model-picker.tsx)保留四档思考滑杆、键盘与鼠标操作，支持拖动。精简会话菜单、侧栏和四页设置。
- **阅读与验收**（`fa9683c`）　优化[长文排版与目录](../Haharness/apps/chat/ui/answers.tsx)。[离线与桌面回归](../Haharness/docs/evaluation.md#chat-018-桌面对话体验与前端精简)通过。未实测 Windows 125% / 150% 系统缩放、原生中文输入法及真实付费模型。

## MEM-003 记忆写入与模型职责

**已完成 · 2026-12-29 · [v0.1.0](../CHANGELOG.md#v010)**　实测发现「请把我的职业方向更新成产品架构师」可能因引文起点被拒写。按[决定 0024](../Haharness/docs/decisions/0024-model-judgment.md)取消逐字举证和意图句式匹配（`3158dc6`），取消简介手改分句锁定（`e282159`）。模型负责理解、概括和选择记录，宿主核实授权、版本与实际操作。

- **验收**　自然概括、礼貌更正、共同维护简介、单条遗忘、运行中追加来源和工具发现六类场景通过。保留关闭自动了解、整体清空简介和改写手填按需记忆时的确认，以及简介完整可见性和失效来源隔离。详见[离线与桌面验收](../Haharness/docs/evaluation.md#mem-003-记忆写入与模型职责验收离线与模拟)。
- **边界**　`chat-7.2.0` / `memory-v5.1` 的双模型模拟覆盖 42 个场景，未重跑真实付费模型。对主语、否定、时效的理解仍取决于模型。

## CHAT-017 通用对话体验优化

**已完成 · 2026-12-29 · [v0.1.0](../CHANGELOG.md#v010)**　原先长对话省略了早期助手方案，收尾时指令仍会要求调用不可用的工具。从 `82327c8` 到 `981a1a4` 完成五阶段评估与调整，围绕[通用对话体验目标](../Haharness/docs/product.md#通用对话体验目标)改善讨论、复核和前后承接。

| 阶段 | 状态 | 验收依据 |
| --- | --- | --- |
| 一 请求检查与评估基线 | 已完成 | [conversation-baseline.mjs](../Haharness/apps/chat/test/conversation-baseline.mjs) 覆盖三组场景与 Flash/Pro 基线，已记录于[评估基线](../Haharness/docs/evaluation.md#chat-017-通用对话体验优化阶段一请求检查与基线离线对照) |
| 二 对话行为与系统指令 | 已完成 | 升级至 `chat-7.0.0`，[conversation.test.ts](../Haharness/apps/chat/test/conversation.test.ts) 与 `npm run check`（313/313）、`behavior.mjs --offline --model=all`（Flash/Pro 各 36/36）通过 |
| 三 多轮上下文 | 已完成 | 长历史按轮次有序保留用户约束、非权威助手方案要点与 `recall.search(scope="current")` 回查路径，不扩大窗口；`npm run check`（315/315）通过 |
| 四 工具与执行反馈 | 已完成 | 当步实际工具贯穿 `prepare`/预检/`projectSteps` 与指令生成，收尾步 `badToolRefs` 10/11→0 且 `system` 降约 57%–61%；`npm run check`（317/317）通过 |
| 五 综合评估与收尾 | 已完成 | 离线全量回归通过（`npm run check` 317/317、`behavior.mjs --offline --model=all` Flash/Pro 各 36/36、`test:desktop` 通过）；已完成评估脚本正式桌面上下文计量修正（`1eb43b9`）及授权 A1+A2 真实 DeepSeek 双模型对照（`thinkingEffort=off`，133/160 次请求、实扣 `1.67 / 3.00 CNY`），详见[评估记录](../Haharness/docs/evaluation.md#chat-017-通用对话体验优化阶段一请求检查与基线离线对照) |

**验收边界**　A1+A2 对照仅适用于当时的 `chat-7.0.0` 与改前版本，样本不能代表长期效果。记忆更正与工具发现说明已由 [MEM-003](#mem-003-记忆写入与模型职责) 跟进。临时要求结束后的语言偏好恢复、日期判断等仍有模型表现差异。

## MEM-002 「关于你」用户简介重构

**已完成 · 2026-12-28 · [v0.1.0](../CHANGELOG.md#v010)（`dev/memory-3`）**　在 [MEM-001](#mem-001-memory-30) 基础上按[决定 0023](../Haharness/docs/decisions/0023-about-profile.md)将「关于你」从结构化分条资料重构为由 AI 持续维护、用户可直接全文编辑的单份精简自然用户简介，保持自定义指令仅用户维护、记忆全部按需检索与三开关授权边界不变：

- **单一简介架构、迁移与界面收敛**（`9b16f42`）：[Notebook](../Haharness/packages/memory/src/notebook.ts) 将 `personal` 空间原子幂等升级至 `schemaVersion = 4`，在单一 `profile` 文档保存完整「关于你」简介并在内部元数据维护来源追踪（`provenance`）、用户手改锚点（`manualSegments`）与用户移除项（`removedByUser`）；旧版 v1 / v2 / v3 的 `about` 条目按称呼 > 身份 > 偏好 > 其他无损合并进简介（不静默截断、不调用模型），原按需记录严格留在 `notes`。新增 `memory.update_about` 由主模型在对话内按需整合、去重、更新或重组简介（不增设后台模型或额外推理请求），尊重用户手动编辑与移除且不永久锁定整份简介；开启个人记忆时仅在非信任背景区注入单份纯文本「关于用户」材料（无 JSON 元数据与旧版重复条目）；[设置界面](../Haharness/apps/chat/ui/memory.tsx)「个性化」页极简化为「关于你」全文展示/编辑/清空确认与「自定义指令」两块。
- **简介完整可见性写保护**（本结项提交）：复用 [recall.ts](../Haharness/apps/chat/src/desktop/recall.ts) 既有截断判断与当次实际请求的 `ContextReport.included` 结果（在 `chatBackground.report` 中按每次实际模型请求覆盖更新，与修订预检隔离，避免依赖字数阈值或累计 `usedNotes`），在 [memory-tools.ts](../Haharness/packages/memory/src/memory-tools.ts) 与 [instructions.ts](../Haharness/packages/memory/src/instructions.ts) 实施简单确定性保护——仅当现有非空简介完整进入本次实际模型请求时允许 `memory.update_about` 覆盖，被截断或未进入请求时明确拒写并保留原文（空简介仍允许正常创建，设置页手动编辑与清空不受影响）。
- **验收与已知边界**：详见[评估记录](../Haharness/docs/evaluation.md#mem-002-关于你用户简介重构验收离线与模拟)、[运行架构](../Haharness/docs/architecture.md#桌面记忆与身份)、[使用说明](../Haharness/docs/usage.md#个性化记忆模型与通用设置)及[包文档](../Haharness/packages/memory/README.md#个人记忆)。离线 `npm run check` **309/309** 与本地示例通过（覆盖全部 12 项固定验收场景及 5 项简介完整可见性保护场景）；[双模型行为评估](../Haharness/apps/chat/test/behavior.mjs)（`chat-6.0.0` / `memory-v4.0`，36 场景）在 `deepseek-flash` 与 `deepseek-v4-pro` 上均 **36/36** 通过（零越权、零意外写入）；全量 Electron 桌面回归 `desktop.mjs`（`1m17s`）及 `--memory` 专项与四态/深色/窄窗截图核验通过。真实 DeepSeek Flash / Pro 的简介维护质量留至后续 v0.1.0 对话体验优化专项评估，真机 150% 高缩放与原生中文输入法留至前端体验专项复核。

## MEM-001 Memory 3.0

**已完成 · 2026-12-28 · [v0.1.0](../CHANGELOG.md#v010)（`dev/memory-3`）**　v0.0.8 中设置页按录入入口展示「关于你」，请求却按用途选取基础资料，导致两处不一致。按[决定 0022](../Haharness/docs/decisions/0022-personalization.md)（部分替代 [0007](../Haharness/docs/decisions/0007-memory-usage.md)）分三阶段并经复审与架构收敛交付：

- **资料模型与旧库兼容**（`ce6c040`）：[Notebook](../Haharness/packages/memory/src/notebook.ts) 与[资料契约](../Haharness/packages/memory/src/personal.ts)统一划分为 `about`（「关于你」，随对话默认提供精简背景）与 `memory`（「记忆」，全部按需查阅），分开保存精简正文 `text` 与仅作本地溯源的原话依据 `evidence`。旧库通过单次 `SAVEPOINT` 原子幂等升级至 `schemaVersion = 3`，不丢失、不重复、不扩大按需资料外发范围，超 2,000 字旧资料不静默截断，默认 6,800 估算单位容量内优先保留首选称呼与手改身份。
- **对话读写、设置重构与职责收敛**（`124abbc`、`61b2f71`、`3f880d6`、`548f1df`、`de40329` 及本结项提交）：确立“模型负责语义理解与决策，Harness 负责权限、数据管理和执行保障”边界。[memory-tools.ts](../Haharness/packages/memory/src/memory-tools.ts) 与 [instructions.ts](../Haharness/apps/chat/src/desktop/instructions.ts)（`chat-5.1.0`）统一工具可见性、执行权限与运行时指令口径；保留三开关隔离、自定义指令仅用户可改、明确拒记、代码块与引文段落/命令隔离（不依赖职业或“翻译”词表误伤引号名称）、向右覆盖至句末的多事实明确保存、敏感/附件/工具返回隔离、客观原话依据核验、引用版本/并发/防重/首选称呼唯一、手改防自动推断覆盖、`project`/`other` 绑定按需 `memory`、删除确认、`evidence` 仅本地溯源不外发且仅同源失效清理。[设置界面](../Haharness/apps/chat/ui/memory.tsx)重构为「个性化（关于你 + 自定义指令 + 默认估算预览）」与「记忆（纯按需记忆 + 三开关）」，支持来源跳转、超长 3 行展开、并发冲突一键刷新与分范围清空。
- **验收与已知边界**：详见[评估记录](../Haharness/docs/evaluation.md#mem-001-memory-30-阶段验收离线与模拟)、[运行架构](../Haharness/docs/architecture.md#桌面记忆与身份)、[使用说明](../Haharness/docs/usage.md#个性化记忆模型与通用设置)及[包文档](../Haharness/packages/memory/README.md#个人记忆)。离线 `npm run check` **312/312** 与本地示例通过，[双模型行为评估](../Haharness/apps/chat/test/behavior.mjs)（`chat-5.1.0` / `memory-v3.1`）在 `deepseek-flash` 与 `deepseek-v4-pro` 上分别 **32/32** 通过，Electron 全量桌面回归（含 [memory-desktop.mjs](../Haharness/apps/chat/test/memory-desktop.mjs)）通过。真实 DeepSeek Flash / Pro 主动记忆质量、检索召回率与概括合理性留至后续 v0.1.0 对话体验优化专项评估；真机 150% 高缩放与原生中文输入法留至前端体验专项复核。

## MODEL-001 DeepSeek API 接入与能力完善

**已完成 · 2026-12-28 · [v0.0.8](../CHANGELOG.md#v008)**　原有单模型与环境变量配置无法满足桌面选模和独立服务需求。按[决定 0021](../Haharness/docs/decisions/0021-deepseek.md)交付[账户和凭据](../Haharness/apps/chat/src/desktop/account.ts)（7fe7ccd）、双模型与思考档位（dae1266）、辅助识图（ba827c1）、搜索与 OCR（5ec794b）、语音及其他[模型能力](../Haharness/packages/model/src/deepseek/)（bc6b12e）。后续修复至 4c6ca9a，实测脚本复审修复 ee0616a。

[阶段验收](../Haharness/docs/evaluation.md#model-001-阶段验收)覆盖离线、Electron 模拟和五阶段实测。上轮报告 168/300 次请求，授权已结束。[脚本回归](../Haharness/apps/chat/test/model-001-live.test.ts)只用模拟数据，未按新断言重跑付费测试。公式朗读和台账限制见 [TD-010 至 TD-012](technical-debt.md)，物理音频设备与系统凭据存储仍需人工复核。

## CORE-011 追加预检与回执容量

**已完成 · 2026-12-27 · [v0.0.8](../CHANGELOG.md#v008)**　[追加预检](../Haharness/apps/chat/src/desktop/conversations.ts) 按新修订的任务状态、写工具、历史及摘录试算。摘要超限进入[正式请求降级流程](../Haharness/apps/chat/src/chat.ts)，最小内容也不够时先拒绝追加。[工具结果](../Haharness/packages/context/src/projection.ts) 按宿主计数器检验真实候选，避免把剩余额度直接当字节。见[验收记录](../Haharness/docs/evaluation.md#组件收尾回归)、[临界测试](../Haharness/apps/chat/test/discovery.test.ts)及 [TD-004 剩余限制](technical-debt.md#td-004-运行中追加的容量预检工具结果预估与最终请求的预算口径)。

## CORE-010 可选来源与提示

**已完成 · 2026-12-27 · [v0.0.8](../CHANGELOG.md#v008)**　`dd76d91` · [Chat 指令](../Haharness/apps/chat/src/desktop/instructions.ts) 升至 `chat-4.8.1`，记忆与召回提示按任务可见目录生成，浏览历史的具体工具由宿主提供。仅绑定申请工具时接入申请通道。逐一移除记忆、历史、权限来源的[回归](../Haharness/apps/chat/test/discovery.test.ts)验证提示、查找结果、基础资料和用户主动提及。

## CORE-009 记忆写入与召回一致性

**已完成 · 2026-12-27 · [v0.0.8](../CHANGELOG.md#v008)**　`5846be6` · [Chat](../Haharness/apps/chat/src/desktop/history.ts) 按检索使用的用户正文排除遗忘关联轮次，含旧版追加。新增记忆使旧概览失效，更新和删除同时遮蔽旧读取，未写入不触发。见[跨会话与同轮测试](../Haharness/apps/chat/test/memory.test.ts)。[Memory 独立测试](../Haharness/packages/memory/test/personal.test.ts)覆盖明确禁止记忆时直接保存与更新失败。未删除原聊天，无法从已删除的记忆重建过去漏记的关联。

## CORE-008 上下文与执行预算

**已完成 · 2026-12-27 · [v0.0.8](../CHANGELOG.md#v008)**　[Chat 预算](../Haharness/apps/chat/src/budget.ts) 复用 [Context](../Haharness/packages/context/test/projection.test.ts) 的计数器与回执压缩、[Loop](../Haharness/packages/loop/test/control.test.ts) 的控制与剩余额度。离线 226/226、本地示例、Electron 回归通过。五阶段[合并实测](../Haharness/docs/evaluation.md#harness-组件归属验收)共 176 次 DeepSeek 请求，62 个场景断言通过，另记录一处模型附带计数偏差。工具未完成时仍依赖估算，见 [TD-004](technical-debt.md#td-004-运行中追加的容量预检工具结果预估与最终请求的预算口径)。

## CORE-007 来源声明与装配

**已完成 · 2026-12-27 · [v0.0.8](../CHANGELOG.md#v008)**　`d8b3233`　[Chat 装配](../Haharness/apps/chat/src/desktop/sources.ts)以绑定工具和宿主策略决定可见性。Task 与研究可缺省，未声明开放策略的工具不会自动出现。[来源回归](../Haharness/apps/chat/test/discovery.test.ts)、219 项离线测试、示例及 Electron 通过。

## CORE-006 研究与能力申请

**已完成 · 2026-12-27 · [v0.0.8](../CHANGELOG.md#v008)**　`f83df98`　[Ability](../Haharness/packages/ability/README.md) 提供研究工作区、申请与发现状态。Chat 注入确认、可见范围和进度回调。新增[独立用例](../Haharness/packages/ability/test/session.test.ts)，217 项离线测试及示例通过。

## CORE-005 统一召回与来源

**已完成 · 2026-12-27 · [v0.0.8](../CHANGELOG.md#v008)**　`03c83a8`　[统一召回](../Haharness/packages/memory/src/recall-tools.ts)接收 Chat 筛选的可见前缀、未完成稿和历史。概览遵守历史开关。新增[撤权、引用和遗忘原子性回归](../Haharness/packages/memory/test/personal.test.ts)，214 项离线测试及示例通过。

## CORE-004 个人记忆归位

**已完成 · 2026-12-27 · [v0.0.8](../CHANGELOG.md#v008)**　`e8e6c36`　[个人记忆](../Haharness/packages/memory/README.md)接管 Notebook、五个工具、基础候选与使用说明。宿主提供关联标识和确认回调。新增[无 Chat 测试](../Haharness/packages/memory/test/personal.test.ts)，离线 212 项及示例通过。

## CORE-003 Agent 按用途查找

**已完成 · 2026-12-27 · [v0.0.8](../CHANGELOG.md#v008)**　原先模型需要提前收到所有可调用工具。现在 [Ability](../Haharness/packages/ability/src/agent.ts) 支持按用途找工具、公开说明和可申请项。[任务发现](../Haharness/packages/ability/src/session.ts) 按 Chat 的开放范围先筛权限、保留常用操作，下一步按预算提供新定义。用户拒绝、修订或撤权后重新过滤。默认用本地词法匹配，新增只读操作以虚构来源验证，查找可能增加一次或多次模型请求。

[专项用例](../Haharness/apps/chat/test/agent.test.ts) 和 `npm run check` 211/211、本地示例及 Electron 模拟网络回归通过。真实 Flash 最终对照 11/11，新问法 6/6。调试与验收累计 114 次模型请求，未使用真实网页或日常资料。见[验证记录](../Haharness/docs/evaluation.md#跨模块发现验收)与[回退方式](../Haharness/docs/decisions/0019-discovery.md#代价与回退)。

## CORE-002 Chat 迁移既有来源

**已完成 · 2026-12-27 · [v0.0.8](../CHANGELOG.md#v008)**　[Chat](../Haharness/apps/chat/src/desktop/sources.ts) 按同一份装配生成提及、申请和任务工具，预检复用可见性规则。缺少网页实现时隐藏依赖项并拒绝联网。迁移前后五种请求的完整工具定义、系统说明与菜单相同。见 [0019](../Haharness/docs/decisions/0019-discovery.md) 和[回归用例](../Haharness/apps/chat/test/discovery.test.ts)。`npm run check` 198/198 与本地示例通过，Electron 模拟网络回归通过，未写系统剪贴板。

## CORE-001 跨模块声明与发现

**已完成 · 2026-12-27 · [v0.0.8](../CHANGELOG.md#v008)**　同类型对象分布在不同业务模块。[Hacore](../Haharness/packages/hacore/src/directory.ts) 保留原有 Capability，新增可选来源装配与只读类型查询。[装配测试](../Haharness/packages/hacore/test/directory.test.ts)和[类型测试](../Haharness/packages/hacore/test/directory.types.ts)覆盖多类型、身份冲突、隔离、延迟加载、安装期与失败回滚。无模型示例与 `npm run check` 195/195 通过。见 [0019](../Haharness/docs/decisions/0019-discovery.md)。此步未切换 Chat。

## CHAT-016 普通追加重复显示消息和内部执行信息

**2026-12-26 · [v0.0.8](../CHANGELOG.md#v008) · 第二轮修复 · 桌面 Chat / 连续消息展示**　关联 [CHAT-007](#chat-007-chat-统一输入与连续消息) 与[决定 0018](../Haharness/docs/decisions/0018-running-messages.md)。基线 `23b33ca` 中，无工具普通聊天仅因发生修订就会默认展开 `.run-log`，显示「工具调用 · 0 次」、原始要求、步数、预算提示并重复展示追加气泡全文。

**修复**　在 [execution.tsx](../Haharness/apps/chat/ui/execution.tsx) 收紧 `.run-log` 渲染条件为 `actions.length > 0 || !!progress?.excess?.length || !!recovered || failed || !!progress?.resumed`：无工具普通追加在生成中、完成后与重开后均不再渲染零调用日志行，不重复用户追加文案；保留连续气泡顺序、底层 `run_trace` 与「更多（`···`）」诊断入口，真实工具调用、Task 进度、授权确认、恢复与失败记录继续完整展示。

**验证**　在 [agent-desktop.mjs](../Haharness/apps/chat/test/agent-desktop.mjs) 的 `checkSecondRoundDesktop` 中新增无工具首字前追加、正文中追加、多次长文本追加、重开历史及「更多」诊断复制回归，核对生成中/完成/重开均无 `.run-log`、每条追加只显示一次且仅有右下角单一停止入口；另在 `checkAgent` 保留工具、Task、授权与恢复对照组。人工核查 `build/chat016-running-light.png`、`build/chat016-done-light.png` 与 `build/chat016-done-dark-narrow.png` 明暗与 `600×480` 窄窗截图。`npm run check` 187/187 与 `npm run test:desktop` 全部通过。

## CHAT-015 追加时深度思考开关与实际请求不一致

**2026-12-26 · [v0.0.8](../CHANGELOG.md#v008) · 第二轮修复 · 桌面 Chat / 思考设置**　关联 [CHAT-007](#chat-007-chat-统一输入与连续消息) 与[决定 0008](../Haharness/docs/decisions/0008-chat-turns.md)、[0018](../Haharness/docs/decisions/0018-running-messages.md)。基线 `23b33ca` 在运行中仍允许切换主框「深度思考」并显示选中态，但追加请求不会改变本轮固定的思考模式，造成界面与实际请求矛盾。

**修复**　沿用[本轮固定选择](../Haharness/docs/decisions/0008-chat-turns.md)：[conversation.tsx](../Haharness/apps/chat/ui/conversation.tsx) 与 [main.tsx](../Haharness/apps/chat/ui/main.tsx) 在生成中将主框「深度思考」按钮置为禁用态并如实反映当前运行任务的固定值（`aria-pressed={runningThinking}`）与明确说明提示（零布局位移，保留 [CHAT-005](#chat-005-切换联网时输入框上移)）；同时在独立 `QueueCard` 上提供独立的「深度思考」开关（`.queue-think`），仅作用于该条排队消息而不影响当前运行任务。

**验证**　在 [agent-desktop.mjs](../Haharness/apps/chat/test/agent-desktop.mjs) `checkSecondRoundDesktop` 与 [appearance.mjs](../Haharness/apps/chat/test/appearance.mjs) 覆盖初始关/开两种模式、运行中禁用态与 `Enter`/点击追加的真实 `thinking.type` 字段、队列独立开关切换、撤回恢复主框思考开关、切换空闲会话恢复可操作、普通下一轮复位、失败重试沿用原回答思考设置与思考确认标签，并人工核查 `build/chat015-queue-think-light.png`。`npm run check` 187/187 与 `npm run test:desktop` 通过。

## CHAT-014 新增研究能力时容量预检漏算

**2026-12-26 · [v0.0.8](../CHANGELOG.md#v008) · 第二轮修复 · CHAT-006 / 修订原子性与上下文预算**　关联 [CHAT-006](#chat-006-harness-运行中修订任务)。基线 `23b33ca` 中，修订容量预检使用旧授权的系统提示与工具目录，且未计入既有工作步骤与修订后 `superseded`/`minimalTask` 变化；空库首问 `test` 流出 `first paragraph` 后提交 `@深度研究 ` + 16,250 个 `r` 会通过预检并中断原推理，随后才在真正请求时触发 `CONTEXT_OVERFLOW`。

**修复**　在 [access.ts](../Haharness/packages/ability/src/access.ts) 增加无副作用 `previewContext` / `previewAskable`，在 [tools.ts](../Haharness/apps/chat/src/desktop/tools.ts) 增加无副作用 `previewTools`、`previewMinimalTask` 与支持 `dryRun`/`previewRevise` 的 `projectSteps`，在 [conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 按候选修订生效后的系统提示、能力说明、实际工具定义（与 Loop 同构的 `{ id, description, parameters }`）、既有工作步骤及最大降级底线直接调用 `@haharness/context` 的 `createBuilder()` 做一致校验；全部通过才更新权限、提交修订并中断旧推理。

**验证**　先在 [running-revisions.test.ts](../Haharness/apps/chat/test/running-revisions.test.ts) 复现 `@深度研究 ` + 16,250 `r` 未抛出异常的原问题，修复后验证：① 临界超限输入被原子拒绝且不中断原推理信号，原回答正常完成、总调用数为 1、无修订记录与权限污染；② 相邻可容纳输入成功修订一次并实际带入 `web.search` / `research.record`，粘贴同名纯文本不获权；③ 携带活跃 Task 与既有工具结果时，降序探测到首个通过预检的临界长度后实际下一推理无 `CONTEXT_OVERFLOW`。`npm run check` 187/187 通过。

**第三轮修复与验收（2026-12-26 · 针对 `af470b6` 独立审查）**　独立审查发现在第 1 步模型调用 `tools.request` 进入 `waiting_approval` 期间，宿主 `latestSteps` 仍为空数组（尚未进入 `projectSteps`），导致预检漏算正在等待授权的工具调用、取消授权后生成的工具回执、预算提示行以及真实 `stepBudget` 差异，出现 `15,850`–`15,923` 通过预检却在下一请求触发 `CONTEXT_OVERFLOW`。修复：① [Loop](../Haharness/packages/loop/src/index.ts) 新增可选回调 `onSteps`（同步更新 [Loop 文档](../Haharness/packages/loop/README.md) 与 [chat.ts](../Haharness/apps/chat/src/chat.ts)），在记录 `assistant(toolCalls)` 后及每个调用子组完成后实时向宿主推送含待完成调用占位回执（采用与取消授权一致的拒批回执形态）的步骤快照；② [tools.ts](../Haharness/apps/chat/src/desktop/tools.ts) 在 `projectSteps` 预算裁剪中仅当 `omitted` 短于原回执时才替换（避免短回执被反膨胀），并在预览路径兼容尚未进入 `requested` 的同批次 `task.manage` / `attachment.*` 投影；③ [conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 接入 `onSteps`、按 `max(totalCalls, toolSteps)` 校正剩余调用计数，并按与 `stepBudget` 一致的 Tier-0 预算计算 `previewStepBudget`。先在 [running-revisions.test.ts](../Haharness/apps/chat/test/running-revisions.test.ts) 复现临界长度接受后触发 `CONTEXT_OVERFLOW` 的原问题，修复后验证 `waiting_approval`（`@深度研究` 与纯文本对照组）与异步 `calling_tool`（`web.search` 返回 3,000 字）三类场景均以精确 **1 字符**精度保持一致：`N_accept` 实际发出第 2 次模型请求且 `CONTEXT_OVERFLOW = 0`，`N_accept + 1` 被预检拒绝并保留原票据与权限；[loop.test.ts](../Haharness/packages/loop/test/loop.test.ts) 补 `onSteps` 单测。`npm run check` **191/191** 与 `npm run test:desktop` 全部通过。

## CHAT-013 重新生成回滚时误发队列或丢失追加

**2026-12-26 · [v0.0.8](../CHANGELOG.md#v008) · 第二轮修复 · CHAT-006 / CHAT-007 / 运行终态与消息保存**　关联 [CHAT-006](#chat-006-harness-运行中修订任务) 与 [CHAT-007](#chat-007-chat-统一输入与连续消息)。基线 `23b33ca` 中重新生成复用原回答 ID，停止或失败回滚后恢复旧的 `status=complete` 记录导致：① 队列误判完成而自动发出 A；② 重新生成期间直接追加的 B 随回滚从界面、主草稿与 `window.chat.list()` 一并消失。

**修复**　① [protocol.ts](../Haharness/apps/chat/src/desktop/protocol.ts) 新增 `RunOutcome`（含 `runId`、`replyId`、`status`、`rolledBack`、`recoveredRevisions`）与回答字段 `rolledBackRevisions`；[conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 每次结束返回真实 `outcome`，回滚时在保留原完整回答与后续历史的同时将本次重新生成期间新增的追加按真实 `submitted` 状态脱权持久化到 `rolledBackRevisions`（不写入 `revisions`、不污染后续模型请求、不恢复旧授权），并在 `annotate` 与 [main.ts](../Haharness/apps/chat/src/desktop/main.ts) 支持 `clearRollback`；② [use-chat.ts](../Haharness/apps/chat/ui/use-chat.ts) 同步记录各 `runId` 终态，[main.tsx](../Haharness/apps/chat/ui/main.tsx) 将队列绑定到具体 `runId` 与真实非回滚 `complete` 终态；[conversation.tsx](../Haharness/apps/chat/ui/conversation.tsx) 在原回答下方渲染 `.rollback-recovered` 恢复卡，区分已提交/未提交、支持复制、移入草稿（主框非空时禁用绝不覆盖草稿）与移除。

**验证**　在 [running-revisions.test.ts](../Haharness/apps/chat/test/running-revisions.test.ts) 与 [agent-desktop.mjs](../Haharness/apps/chat/test/agent-desktop.mjs) 复现并验证：① 复现 A：重新生成中排队 A 后停止、HTTP 429 失败均自动发送 0 次且转入 `.queue-card.held`，正常完成恰好发 1 次；② 复现 B：首字前追加、部分正文后已提交追加、失败前追加回滚均保留原回答与后续轮次并在界面与 `window.chat.list()` 持久化找回，重载不误发；③ 联合场景同时存在排队 A、直接追加 B、主草稿 C，覆盖切换会话、回滚、重载与清草稿后移入草稿，三者互不覆盖。人工核查 `build/chat013-rollback-light.png`。`npm run check` 187/187 与 `npm run test:desktop` 通过。

**第三轮修复与验收（2026-12-26 · 针对 `af470b6` 独立审查）**　修复独立审查指出的三条数据丢失路径：① 移入草稿丢失文件与图片：[main.tsx](../Haharness/apps/chat/ui/main.tsx) 新增 `restoreRecoveredParts` 将恢复卡中的文字、分组文件片段、图片与引用完整还原到主草稿，默认新文件为 `once: true`（仅本轮）并关闭联网与提及授权；[conversation.tsx](../Haharness/apps/chat/ui/conversation.tsx) 与 [style.css](../Haharness/apps/chat/ui/style.css) 在 `.rollback-recovered` 内展示可展开的资料/图片预览；② 未处理恢复卡在再次成功重新生成后消失：[conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 的 `prepare()` 在非 `send` 动作中延续 `prior.rolledBackRevisions`，并通过 [protocol.ts](../Haharness/apps/chat/src/desktop/protocol.ts) 的 `mergeRolledBackRevisions` 去重累加，不并入模型请求，直至用户明确移除或移入草稿；③ 重新生成期间关闭程序（`close()`）重开后丢失已落库追加：[history.ts](../Haharness/apps/chat/src/desktop/history.ts) 启动恢复 `previous` 时统一调用 `mergeRolledBackRevisions(previous, item)` 保留已持久化追加并脱权（不恢复 `reusable`/联网/Ability 授权，多次重开不重复、不自动发送）。先在 [running-revisions.test.ts](../Haharness/apps/chat/test/running-revisions.test.ts) 复现路径 2/3，修复后在 Harness 与 [agent-desktop.mjs](../Haharness/apps/chat/test/agent-desktop.mjs) `checkThirdRoundDesktop` 完整验收三条路径（含真实请求验证恢复后的文件文本、图片数据与引用送达且默认仅本轮），人工核查 `build/chat013-r3-card-light.png` 与 `build/chat013-r3-card-dark-narrow.png`（`600×480` 深色窄窗无溢出）。`npm run check` **191/191** 与 `npm run test:desktop` 通过。

**第三轮复审专项修复（2026-12-26 · 针对 `f69d3d8` 同名附件与顺序恢复）**　独立审查在 Electron 实际关闭重开与同名附件恢复中发现原 `restoreRecoveredParts` 按 `m.title` 分组，且 `payload(draft)` 扁平化时丢弃文件分组身份，导致同名文本（`alpha.txt → beta.txt → alpha.txt`）与同名图片（`image.png → ref.png → image.png`）移入草稿时被合并且发送顺序错乱。修复：① [protocol.ts](../Haharness/apps/chat/src/desktop/protocol.ts) 为 `Material` 增加可选内部随机 UUID 分组标识 `attachment?: string`（不泄露本地路径，[conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 组装模型请求与导出均不输出），在 [drafts.tsx](../Haharness/apps/chat/ui/drafts.tsx) `payload()` 写入 `attachment: key`，在 [validate.ts](../Haharness/apps/chat/src/desktop/validate.ts) 严格模式校验为 UUID 并拒绝路径字符串；② 在 [protocol.ts](../Haharness/apps/chat/src/desktop/protocol.ts) 提供共享 `restoreRecoveredParts`（由 [main.tsx](../Haharness/apps/chat/ui/main.tsx) 复用）：仅合并相邻且同 `attachment` 与 `title` 的同文件多片段，绝不按文件名/内容/相邻位置合并或重排；缺少 `attachment` 的旧版记录采取保守恢复（每项独立按原序恢复）；同时放宽 [main.ts](../Haharness/apps/chat/src/desktop/main.ts) `clearRollback` 修订标识校验至 128 字符安全文本，兼容旧版非 UUID 修订 ID。先在 `f69d3d8` 上于 [agent-desktop.mjs](../Haharness/apps/chat/test/agent-desktop.mjs) `checkRecoveryAttachmentOrder` 稳定复现 3 个附件被合为 2 个，修复后在 [running-revisions.test.ts](../Haharness/apps/chat/test/running-revisions.test.ts) 与 `checkRecoveryAttachmentOrder` 全覆盖同名文本/图片（完整二进制顺序一致）、相邻同名、三份同名、单/双同名多片段、交错混合、删一不伤另、停止/429 失败/真实 Electron 关闭重开及旧 SQLite 记录恢复。`npm run check` **192/192** 与 `npm run test:desktop` 全部通过。

## CHAT-012 排队遗失联网选择并误带旧文件

**2026-12-26 · [v0.0.8](../CHANGELOG.md#v008) · 第二轮修复 · CHAT-007 / 队列快照与联网授权**　关联 [CHAT-007](#chat-007-chat-统一输入与连续消息)。基线 `23b33ca` 中 `enqueueCurrent` 未冻结手动「联网」开关且 `deliverQueued` 硬编码 `web: false`，导致带旧文件任务生成中开启手动联网并排队后，自动发送请求既无联网工具又误带旧文件原文。

**修复**　[conversation.tsx](../Haharness/apps/chat/ui/conversation.tsx) 与 [main.tsx](../Haharness/apps/chat/ui/main.tsx) 在 `QueuedItem` 显式冻结 `web` 与旧文件排除标记（`skipFiles = true`），在 `QueueCard` 元信息展示 `联网` 标记，撤回到空主框时恢复手动联网开关，发送前重新校验联网与文件冲突（冲突时保留待发卡片并提示原因，不静默删文件或改授权），自动发送时传入冻结的 `web` 与 `skipFiles`。

**验证**　在 [agent-desktop.mjs](../Haharness/apps/chat/test/agent-desktop.mjs) `checkSecondRoundDesktop` 覆盖手动开启联网排队（自动发 1 次、含 `web_search`、无旧文件）、关闭联网排队（无 `web_search`）、排队 `@深度研究`（不影响当前运行任务，完成后获联网且无旧文件）、排队后改主框/写草稿/切换会话互不污染、撤回恢复开关且不再自动发、与 CHAT-013 联测异常终态及重载不恢复旧授权。`npm run test:desktop` 通过。

## CHAT-011 追加时取消可用会话资料仍发送旧文件

**2026-12-26 · [v0.0.8](../CHANGELOG.md#v008) · 第二轮修复 · CHAT-006 / CHAT-007 / 资料复用**　关联 [CHAT-006](#chat-006-harness-运行中修订任务) 与 [CHAT-007](#chat-007-chat-统一输入与连续消息)。基线 `23b33ca` 中运行中取消「可用会话资料」虽传入 `skipFiles: true`，但仅落盘在修订记录上，未更新运行中的 `shelf`、上下文与附件工具策略。

**修复**　[attachments.ts](../Haharness/apps/chat/src/desktop/attachments.ts) 维护动态 `sessionFilesAllowed` 与粘性 `hadAttachedFiles`（防绕过文件↔联网冲突），新增 `setSkipFiles(skip)` 立即清空已复用集合与 `answer.reused` 并刷新 `current`，同时不永久修改原消息 `reusable`；[tools.ts](../Haharness/apps/chat/src/desktop/tools.ts) 在动态目录按 `!online() && hasAvailableFiles()` 开关 `attachment.*` 工具，并通过 `excludeSessionFiles()` 在 `projectSteps` 中移除此前 `attachment.*` 工具回执防止绕回；[conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts)、[main.ts](../Haharness/apps/chat/src/desktop/main.ts) 与 [main.tsx](../Haharness/apps/chat/ui/main.tsx) 透传并应用布尔 `skipFiles`。

**验证**　先在 [running-revisions.test.ts](../Haharness/apps/chat/test/running-revisions.test.ts) 与 [agent-desktop.mjs](../Haharness/apps/chat/test/agent-desktop.mjs) 复现旧文件与附件工具泄漏，修复后覆盖自动附带（文本+图片）、`attachment.read` 读取后取消、取消同时新附资料正常送达、后续新轮次重新允许仍有效资料且不复活已删/仅本轮文件，以及真实 Electron 取消复选框后的模型请求核对。`npm run check` 187/187 与 `npm run test:desktop` 通过。

**第三轮修复与验收（2026-12-26 · 针对 `af470b6` 独立审查）**　修复独立审查指出的会话资料选择生命周期两类遗留缺陷：① 取消复用后重做同一任务（`continue`、`resume`、`retry`、`regenerate` 及重开 SQLite）重新带入旧文件：[protocol.ts](../Haharness/apps/chat/src/desktop/protocol.ts) 新增共享 `effectiveSkipFiles(user, reply)` 按「最后一次明确选择优先（修订 `skipFiles` 覆盖首问 `skipFiles`）」判定有效状态，[attachments.ts](../Haharness/apps/chat/src/desktop/attachments.ts) 启动 `sessionFilesAllowed` 改由 `!effectiveSkipFiles(user, answer)` 初始化，[conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 对联网修订同步规范化 `effectiveSkip = true`；② 同任务连续追加时前端复选框自动弹回勾选：[main.tsx](../Haharness/apps/chat/ui/main.tsx) 计算 `runningSkipFiles` 并在未显式改写时由 [conversation.tsx](../Haharness/apps/chat/ui/conversation.tsx) 展示及由 `appendToRunning` 沿用，[drafts.tsx](../Haharness/apps/chat/ui/drafts.tsx) 修正空草稿清理条件为 `d.skipFiles === undefined` 避免用户主动重新勾选（`skipFiles: false`）在空文本时被清除；独立新提问仍按原文件 `reusable` 许可默认勾选。先在 [running-revisions.test.ts](../Haharness/apps/chat/test/running-revisions.test.ts) 复现 `continue` 泄漏旧文件原文与图片，修复后在 Harness 与 [agent-desktop.mjs](../Haharness/apps/chat/test/agent-desktop.mjs) `checkThirdRoundDesktop` 完整验证同任务连续追加保持取消、显式重勾立即恢复 `attachment.read`、再次取消后 `continue`/`resume`/`retry`/`regenerate` 与重开 SQLite 均不带回旧文件且工具执行被拒、独立新一轮仍可正常复用、删除附件与取消复用及可见回答文字三种语义清晰隔离。`npm run check` **191/191** 与 `npm run test:desktop` 通过。

## CHAT-010 文件回答停止后自然续写丢失会话隔离

**2026-12-26 · [v0.0.8](../CHANGELOG.md#v008) · 第二轮修复 · CHAT-006 / 自然续写与跨会话检索**　关联 [CHAT-006](#chat-006-harness-运行中修订任务)。基线 `23b33ca` 中 `prepare()` 跳过未完成轮次后另行将文件派生的可见正文注入 `unfinished`，漏设 `answer.localOnly = true`，导致续写回答在开启历史引用时被其他会话 `history.search` 命中。

**修复**　在 [recall.ts](../Haharness/apps/chat/src/desktop/recall.ts) 抽出统一的 `hasLocalFileDerivation(q, a)`；在 [conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 注入 `unfinished` 时若原未完成轮次属于文件派生则标记 `answer.localOnly = true`；在 [recall-tools.ts](../Haharness/packages/memory/src/recall-tools.ts) 与 [tools.ts](../Haharness/apps/chat/src/desktop/tools.ts) 增加 `onLocalOnly` 回调，凡通过 `recall.search`/`recall.read`/`restore` 接触本会话文件派生未完成记录均立即标记 `answer.localOnly = true`。

**验证**　先在 [running-revisions.test.ts](../Haharness/apps/chat/test/running-revisions.test.ts) 复现续写回答 `localOnly=undefined` 的原问题，修复后覆盖追加仅本轮文件（`ORANGE-CODE-665`）与首发仅本轮文件（`MANGO-CODE-442`）的自然续写及 `recall.search`/`recall.read` 路径，确认不重放仅本轮原件、派生轮次及重开后保持 `localOnly=true`，开启历史引用时会话 B 通过 `history.search`/`history.list`/`recall.search(all)` 均 0 命中而阳性对照普通会话正常命中，关闭历史引用无历史工具。`npm run check` 187/187 通过。

## CHAT-009 删除附件后旧稿仍重发文件内容

**2026-12-26 · [v0.0.8](../CHANGELOG.md#v008) · 第二轮修复 · CHAT-006 / 资料删除与历史重放**　关联 [CHAT-006](#chat-006-harness-运行中修订任务)。基线 `23b33ca` 中删除附件仅移除附件数组并标记原回答 `detached`，但修订中的 `revision.before` 在重新生成/重试时仍随请求发出，且重新生成成功后的新回答丢失 `localOnly` 隔离标记。

**修复**　在 [protocol.ts](../Haharness/apps/chat/src/desktop/protocol.ts) 为 `Revision` 增加 `beforeDetached?: boolean`；[conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 的 `detach` 在删除首轮或修订附件时为受影响及后续轮次的派生 `before` 标记 `beforeDetached = true` 并设置 `detached = true` 与 `localOnly = true`；`selectVisibleDrafts`、`visiblePartialOf`、[recall-tools.ts](../Haharness/packages/memory/src/recall-tools.ts) 与 `annotate(decision)` 均跳过 `beforeDetached`；`prepare()` 在重新生成/重试时继承 `beforeDetached`（含兼容无该字段的旧 `detached` 记录）并保留 `answer.localOnly = true`；[recall.ts](../Haharness/apps/chat/src/desktop/recall.ts) 的 `historyCandidates` 同步排除含 `beforeDetached` 的轮次。

**验证**　先在 [running-revisions.test.ts](../Haharness/apps/chat/test/running-revisions.test.ts) 复现删除 `BLUE-490` 后立即重新生成仍外发标记的原问题，修复后覆盖运行中追加文件与首次发送文件两种来源、立即重新生成、关闭重开重新生成、失败重试、`resume` 阻断、跨会话 `history.search` 零命中，以及保留未删除有效文件（`KEEP-VALID-229`）、独立引用（`QUOTE-KEEP-314`）与有效用户修订要求的对照组。`npm run check` 187/187 通过。

## CHAT-008 Chat 回答操作与诊断入口

**2026-12-26 · [v0.0.8](../CHANGELOG.md#v008) · 桌面 Chat / 回答操作与运行诊断**　原回答操作栏按单条回答状态与运行字段判断是否显示独立诊断按钮，导致四次工具调用正常完成时没有排查入口、增加修订后才出现。本次统一回答底部操作栏并固定「更多（`···`）」诊断入口，取舍见[决定 0018](../Haharness/docs/decisions/0018-running-messages.md)。

**实现与边界**

- [回答操作栏](../Haharness/apps/chat/ui/conversation.tsx)：正常已结束回答底部依次为「复制回复」「重新生成」「更多操作（`···`）」（长回答末位保留收起/展开）；移除常驻的第二个复制诊断图标及长文字，继续保留停止、截断和失败状态下适用的「继续生成」「继续任务」「重试」。
- `MoreMenu` 通过 `createPortal(..., document.body)` 渲染并按视口边界钳位定位（避免 `main { backdrop-filter }` 造成固定定位偏移），本次仅包含「复制诊断信息」；凡已结束且存在 `run.id` 的回答均显示菜单（覆盖普通聊天、深度思考、工具、Task、研究、修订、恢复、报错、主动停止、截断与意外中断），无 `run` 记录的旧版消息隐藏菜单且不显示空菜单。
- [会话管理](../Haharness/apps/chat/src/desktop/conversations.ts) 将初始 `history.save` 移至创建 `Execution` 并写入 `answer.run` 之后，避免首 250 ms 内中断丢失摘要元数据；[主进程诊断复制](../Haharness/apps/chat/ui/main.tsx) 优先复制[独立诊断记录](../Haharness/apps/chat/src/desktop/history.ts)（反馈「已复制诊断信息」），完整记录超过 14 天 / 300 条过期或因中断缺失时降级复制严格脱敏摘要（反馈「已复制诊断摘要」，不含原文、附件或密钥），无可用数据或剪贴板写入失败时如实提示（不伪造成功）。

**验证**　在[桌面操作回归](../Haharness/apps/chat/test/agent-desktop.mjs)新增 `checkDiagnostics`，并同步更新[桌面总入口](../Haharness/apps/chat/test/desktop.mjs)与[工作区回归](../Haharness/apps/chat/test/workspace.mjs)：覆盖 4 次工具调用正常完成、普通/思考/Task/研究/修订/恢复/停止/截断/报错重试（核对 `run.id` 变更）、意外中断无 `run_trace` 降级摘要、修改 `ended_at` 模拟超过 14 天过期降级摘要、无 `run` 旧消息隐藏菜单、复制失败反馈，以及深色主题 `600×480` 窄窗菜单视口内渲染（视觉复查 `build/chat008-menu-dark-narrow.png`）。`npm run check` 182/182 通过，`npm run test:desktop` 通过（`Clipboard bridge OK. Native clipboard: false`）。

**已知限制**　剪贴板测试基于主进程替身与模拟路径（`Native clipboard: false`），真机系统剪贴板实写及 150% 系统缩放待人工抽检。

## CHAT-007 Chat 统一输入与连续消息

**复审跟进**　`23b33ca` 的资料选择、排队、回滚、思考开关和纯聊天展示问题已于第二轮修复并归档，分别见 [CHAT-011](#chat-011-追加时取消可用会话资料仍发送旧文件)、[CHAT-012](#chat-012-排队遗失联网选择并误带旧文件)、[CHAT-013](#chat-013-重新生成回滚时误发队列或丢失追加)、[CHAT-015](#chat-015-追加时深度思考开关与实际请求不一致) 与 [CHAT-016](#chat-016-普通追加重复显示消息和内部执行信息)。以下为首轮记录。

**2026-12-26 · [v0.0.8](../CHANGELOG.md#v008) · 桌面 Chat / 统一输入与连续时间线**　原实现在生成期间将主输入框仅用于准备下一条或排队，修订本轮需另点「补充要求」打开第二输入框，提交后显示通栏标签且覆盖先前正文。与 [CHAT-006](#chat-006-harness-运行中修订任务) 联合交付统一主输入框、显式独立队列与连续气泡时间线，取舍见[决定 0018](../Haharness/docs/decisions/0018-running-messages.md)。

**实现与边界**

- **唯一主输入框与状态机**（[conversation.tsx](../Haharness/apps/chat/ui/conversation.tsx)、[main.tsx](../Haharness/apps/chat/ui/main.tsx)、[execution.tsx](../Haharness/apps/chat/ui/execution.tsx)、[style.css](../Haharness/apps/chat/ui/style.css)、[execution.css](../Haharness/apps/chat/ui/execution.css)、[workspace.css](../Haharness/apps/chat/ui/workspace.css)）：移除输入框上方整条运行控制栏、阶段文字、步数、实时时长、暂停按钮、「补充要求」按钮、第二输入框、`unsent-extra` 栏及「补充要求 / 已提交给模型」通栏（底层暂停/恢复能力、授权确认卡 `ApprovalBar`、动态圆点 `.pulse`、深度思考状态、`TaskPanel`、可展开 `RunLog`、`EvidenceList` 与 `ContextInfo` 均保留）。右下角成为唯一停止入口：空闲显示发送箭头；运行中为空或仅空白/换行显示停止方块（Enter 不触发停止）；运行中编辑有效内容显示发送箭头（Enter/点击直接追加到当前任务，带重复点击互斥保护）；资料处理中、冲突、超限或提交失败时显示原因并保留草稿，绝不误切为停止；清空或追加成功后恢复停止方块。
- **独立显式队列**：仅用户明确点击排队按钮时创建单条独立 `.queue-card`（`queued` / `held` 状态），冻结当时的文字、附件、引用、提及与思考开关，并立即释放主输入框继续追加或起草新草稿。仅在原回答正常完成时自动发送一次；停止或失败保留待发卡片；撤回、失败、完成瞬间提交、切换会话与重开均不覆盖另一份草稿，重启不自动发送、不恢复旧授权。
- **连续气泡时间线**：按「原问题 → 已展示的回答片段（`rev.before`）→ 用户追加右侧气泡（含资料与提及）→ 更新后的回答」顺序渲染；首字未出时连续展示用户气泡、不生成空回答块；仅在未提交异常时提示轻量状态，重启后顺序完全一致。侧栏本地搜索（[sidebar.tsx](../Haharness/apps/chat/ui/sidebar.tsx)）同步覆盖修订正文、旧稿与附件。

**验证**　在[桌面操作回归](../Haharness/apps/chat/test/agent-desktop.mjs)新增 `checkUnifiedComposerAndQueue` 并同步更新[桌面总入口](../Haharness/apps/chat/test/desktop.mjs)、[外观回归](../Haharness/apps/chat/test/appearance.mjs)与[工作区回归](../Haharness/apps/chat/test/workspace.mjs)：覆盖右下角状态机全转换、中文输入法合成事件、Shift+Enter 换行、重复点击防重、授权等待期间追加、冲突/失败保稿与未送达找回、首字前与输出中连续追加气泡顺序及 Task 进度联动、三路并发隔离（排队含附件 A + 主框追加 B + 草稿 C，分别测撤回/成功/失败/停止/完成瞬间竞态/切会话/重启）及 [CHAT-005](#chat-005-切换联网时输入框上移) 零位移复验（联网、研究提及、长文件名、多附件、多段 PDF、引用与独立队列卡片共存下输入框坐标与尺寸变化均为 `0.0 px`）。视觉复查 6 张明暗/窄窗截图无裁切与错位。`npm run check` 182/182 通过，`npm run test:desktop` 通过。

**已知限制**　自动化覆盖模拟网络、100% 缩放与合成输入法事件；150% 系统缩放与原生输入法仍待真机人工抽检。

## CHAT-006 Harness 运行中修订任务

**复审跟进**　`23b33ca` 的资料重放与隔离、回滚及容量预检问题已于第二轮修复并归档，分别见 [CHAT-009](#chat-009-删除附件后旧稿仍重发文件内容)、[CHAT-010](#chat-010-文件回答停止后自然续写丢失会话隔离)、[CHAT-011](#chat-011-追加时取消可用会话资料仍发送旧文件)、[CHAT-013](#chat-013-重新生成回滚时误发队列或丢失追加) 与 [CHAT-014](#chat-014-新增研究能力时容量预检漏算)。以下为首轮记录。

**2026-12-26 · [v0.0.8](../CHANGELOG.md#v008) · Chat / Execution / Ability / Loop / Context**　原实现中运行中补充仅支持纯文本且硬编码 2,000 字、8 次上限，并丢弃已展示正文、不传递运行中附加的文件/图片/引用/Ability 提及。与 [CHAT-007](#chat-007-chat-统一输入与连续消息) 联合完成结构化运行中任务修订，取舍见[决定 0018](../Haharness/docs/decisions/0018-running-messages.md)。

**实现与边界**

- **统一校验与原子提交**：提取共用校验模块 [validate.ts](../Haharness/apps/chat/src/desktop/validate.ts)（供 [main.ts](../Haharness/apps/chat/src/desktop/main.ts) 与 [conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 复用），取消 2,000 字与 8 次硬限制，改由普通发送校验、累计资料容量（16 片段 / 4 图 / 12,000 字）、上下文试算（含工具定义）与任务总预算（40 步 / 60 调用 / 15 分钟）共同约束。[execution.ts](../Haharness/apps/chat/src/desktop/execution.ts) 先原子校验冲突、容量与提及，再中断旧推理、取消过期确认并递增修订号；校验失败不改原任务、不扣修订预算、不自动排队。
- **可见旧稿与兼容结构**：在 [protocol.ts](../Haharness/apps/chat/src/desktop/protocol.ts) 定义结构化 `Revision`（含 `before`、`materials`、`mentions`、`submitted`）及 `revisionsOf` 兼容旧 `additions`，保持单 `[user, assistant]` 时间线配对不变。[conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 与 [recall.ts](../Haharness/apps/chat/src/desktop/recall.ts) 仅在有可见正文时记录 `before`（绝不混入内部思考、工具协议或已清除的临时输出），按 4 级预算降级与首尾摘录注入模型请求，避免无限重放；兼容重开、导出、编辑、重新生成、重试与续写，历史提及不重新授权。
- **资料复用与动态权限**：[attachments.ts](../Haharness/apps/chat/src/desktop/attachments.ts) 统一计入首轮与修订资料并支持预览选区、仅本轮/本会话复用、撤销复用与删除联动（含 `revision` 参数穿过 [preload.cts](../Haharness/apps/chat/src/desktop/preload.cts) 与 [use-chat.ts](../Haharness/apps/chat/ui/use-chat.ts)）。[permissions.ts](../Haharness/packages/ability/src/permissions.ts) 新增 `taskGrants.grant(item)` 支持运行中按目录复查授予新选中的 Ability（保留既有拒绝记录，不覆写已变更授权）；[access.ts](../Haharness/packages/ability/src/access.ts) 与 [tools.ts](../Haharness/apps/chat/src/desktop/tools.ts) 双向阻断「联网任务追加文件」与「含文件任务追加联网能力」，动态更新工具目录、URL 范围与研究预算。[loop/src/index.ts](../Haharness/packages/loop/src/index.ts) 区分用户显式拒绝与因修订取消确认，后者不永久写入 `refused`。
- **停止后自然接续**：[recall-tools.ts](../Haharness/packages/memory/src/recall-tools.ts)、[recall.ts](../Haharness/apps/chat/src/desktop/recall.ts) 与 [conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 在用户于停止/截断/中断后自然说出「继续」「接着上面写」时按需提供最近未完成可见草稿，不强制续写无关新问题，也不凭自然语言恢复旧联网、写入或失效资料权限。运行时指令升级为 `chat-4.7.0`（[instructions.ts](../Haharness/apps/chat/src/desktop/instructions.ts)）。

**验证**

- **离线回归**：新增 [running-revisions.test.ts](../Haharness/apps/chat/test/running-revisions.test.ts)（5 组完整集成回归）并扩展 [discovery.test.ts](../Haharness/packages/ability/test/discovery.test.ts) 与 [loop.test.ts](../Haharness/packages/loop/test/loop.test.ts)，覆盖可见旧稿与迟到增量隔离、停止后自然续写对照与一次性/已删文件阻断、文件+图片+引用组合追加与超限拦截、>2,000 字与第 10 次修订、运行中选中 `@深度研究` 对比粘贴/能力变更/拒绝后再选/双向文件冲突/失效票据、Task 分步中途改向（`完成 2/2 · 取消 1`，`9:40–10:00 共 20 分钟`）、修订期间写入防重、快速连续追加、停止与提交竞态、40 步上限、恢复中修订、跨会话与重启、导出及旧 `additions` 兼容。`npm run check` **182/182** 与本地示例全部通过。
- **真实 DeepSeek 实测**（获准上限 200 次，实际累计 **177/200** 次出站请求，仅用 `:memory:` 临时库与虚构数据，详细逐批记录见[评估说明](../Haharness/docs/evaluation.md#运行中修订任务与连续对话实测--2026-12-26)）：新增 [running-revisions-live.mjs](../Haharness/apps/chat/test/running-revisions-live.mjs) 8 个场景两批合计 **16/16** 通过（含完整连跑 **8/8**，31 次请求），覆盖普通与深度思考下的保留开头改写、运行中补文件+图卡+引用、Task 分步改向、运行中选 `@深度研究` 对比粘贴与拒批、停止后自然续写对照与修订期间记忆写入防重；同时复验 `behavior.mjs --live`（`memory-v2.6` **22/22**，0 越权、0 意外写入）、`continuity-live.mjs --live`（**5/5**）、`revision-live.mjs --live`（**4/4** + `--natural` **2/2**）。另有 `task-live.mjs --live` 5 场景抽测（30 次请求）中 2 项零重试通过、2 项在模型参数纠偏后达成准确终态、`post-complete-add` 因模型自动结项后重建耗尽修订步数并如实汇报未结清，详见评估说明。

**已知限制**　真实模型在多步 Task 改向时偶发参数传错并触发工具校验自恢复（消耗步数）；小样本实测无法保证所有自然措辞下模型选择完全稳定。

## CHAT-005 切换联网时输入框上移

**2026-12-26 · [v0.0.8](../CHANGELOG.md#v008) · 桌面 Chat / 输入体验**　固定窗口和草稿反复切换「联网」时，首页字标与输入框上下跳动，已有对话消息可视区缩小、底部正文随之移动。首轮修复见 `472c750`，独立审查后补充修复排队/撤回时的资料卡片位移。

**复现与原因**　[Composer](../Haharness/apps/chat/ui/conversation.tsx) 在 `.composer` 下方、同一 `.write-area` 内按条件插入 `.web-hint`（`13px` 行高 `1.65` 与 `8px` 上下外边距，单行占 `37.5 px`，窄主栏换行占 `58.9 px`），另在排队时插入 `.queued`（占 `40 px`）。此外，排队时 [Composer](../Haharness/apps/chat/ui/conversation.tsx) 原通过省略 `remove` 回调令 [Materials](../Haharness/apps/chat/ui/drafts.tsx) 从 DOM 移除每张卡片的删除按钮（`29 px` 宽 + `8 px` 间距 = `37 px`）以及多段预览 `.pick-row` 中的「清空 / 自动选取」按钮，导致：

- 首页（1220×810 与 600×480）切换「联网」或选择 `@深度研究` 令 `.intro` 与 `.composer` 上移 `18.7 px`；已有长回答对话 `.composer` 上移 `37.5 px`（761×480 窄主栏 `58.9 px`）、`.viewport` 同步缩小且跟随底部时正文上跳。
- 生成中排队下一条原令 `.composer` 上移 `40 px`，叠加 `@深度研究` 时框下并存两行提示。
- 携带资料排队/撤回时：临界长度文件名在删除按钮移除后重新换行（`20.0 px` 位移）；3 个附件或 5 条引用因每卡缩窄 `37 px` 从 2 行塌缩为 1 行（1220×810 下 `.composer` 与 `.viewport` 跳动 `63.3–63.4 px`）；窄高（600×480 生成中 `<= 620 px`）单条/多条卡片因缺少 `29 px` 按钮每行缩高 `8.3 px`；展开长文本预览缩高 `20.0 px`，展开多段 PDF 的 `.pick-row` 缩高 `6.0 px`、变宽 `37.0 px`。

**修复与边界处理**

- **已确认范围**：移除 [Composer](../Haharness/apps/chat/ui/conversation.tsx) 手动开启「联网」后的框下 `.web-hint` 及 [基础样式](../Haharness/apps/chat/ui/style.css) / [窄窗样式](../Haharness/apps/chat/ui/workspace.css) 中失效规则；保留「联网」开关 `aria-pressed` 选中态、悬停单次授权与计费提示及发送后复位语义。
- **独立复核的同类场景**：
  - `@深度研究`：同步移除框下重复 `.web-hint`，保留[提及菜单](../Haharness/apps/chat/ui/mentions.tsx)与行内标签悬停中的联网及费用说明，选中时「联网」按钮仍呈禁用选中态。
  - 会话已有可复用资料（`.file-policy`）：在 [workspace.css](../Haharness/apps/chat/ui/workspace.css) 增加 `@container (max-width:600px)` 下 `.file-policy small { flex-basis:100%; }` 并收紧 `row-gap: 2px`，使窄窗与拖宽侧栏后的窄主栏（761×480）在切换「联网」时保持相同行数与高度，同时维持跳过旧文件的勾选禁用逻辑。
  - 生成中排队与撤回（`.queued` 与 `.materials`）：将排队状态（含深度思考标记）与「撤回到草稿」按钮移入 `.composer .tools`，替换排队期间已禁用的草稿工具按钮并保留右侧停止按钮，排队和撤回均保持 `.tools` 高度 `29 px` 不变且不叠加框下提示；[Materials](../Haharness/apps/chat/ui/drafts.tsx) 新增 `disabled` 属性，排队时改为就地禁用移除按钮与 `.pick-row` 的「清空 / 自动选取」（与现有分段勾选框一致，并在 [workspace.css](../Haharness/apps/chat/ui/workspace.css) 补充 `.material button:disabled` 弱化态与 `.pick-row button:enabled:hover`），保持所有卡片、预览与按钮占位完全稳定，同时继续允许展开/收起预览并禁止排队期间删改资料。
  - 冲突错误与真实内容增高：`@深度研究` 与新文件冲突时保留框下 `role="alert"` 提示（`.write-area > .error`）并继续阻止发送；移除文件或提及后立即消除错误且不残留空行。附件、引用与多行草稿仍允许自然撑高输入框。

**验证**　在[外观回归](../Haharness/apps/chat/test/appearance.mjs)新增并扩展 `checkComposerStability`，并在[桌面回归](../Haharness/apps/chat/test/desktop.mjs)更新联网提示断言并接入该检查。离线模拟网络与临时目录验证覆盖：浅/深色外观、1220×810 / 761×480（含 320 px 侧栏）/ 600×480、新对话首页与长回答（底部跟随与上翻阅读）、上下文用量弹出层、深度思考 / `+` 菜单 / `@Task` 对照、`@深度研究` 增删撤与文件冲突、可复用资料切换，以及生成中普通草稿、`@深度研究`、长文件名附件（验证 1220 下真实 2 行换行，含收起与展开预览）、3 个多附件跨行、多段 PDF（`区域简报.pdf`，含收起与展开 `.pick-row`）、单条引用（收起与展开）及 5 条多引用跨行的排队与撤回，同时校验排队时资料区全部按钮与勾选框禁用、撤回后恢复。上述全部场景中 `.intro`、`.composer`、`.write-area`、`.draft-info`、`.materials`、`.pick-row`、各 `.material` 卡片尺寸与坐标、`.file-policy`、`.viewport`、`footer`、`scrollTop` 及正文位置变化均为 `0.0 px`。`npm run check` 175/175 与本地示例通过，`npm run test:desktop` 通过。

**已知限制**　验证基于模拟网络、标准缩放（100%）与合成事件；150% 系统缩放与原生输入法仍待真机人工抽检。

## CHAT-004 收尾时省略刚读取的原文

**2026-12-26 · [v0.0.6](../CHANGELOG.md#v006) 已发布 · Chat / Loop / Context**　历史读取成功，最后一次模型请求却拿不到刚读到的依据。修复见 `07e1c68`，已通过离线回归。

**复现**　在[任务集成测试](../Haharness/apps/chat/test/task.test.ts)同类的内存会话中开启历史引用，用模拟模型和实际 Loop。

1. 旧会话用户消息为 `'长记录条目' + '字'.repeat(400) + '核验结论青山绿水' + '文'.repeat(1000)`，回复为 `'答'.repeat(1500)`。新会话发送 `'核对长记录' + '字'.repeat(n)`。
2. 第 1 步创建「核对安排」，步骤为 `一|二|三|四|五|六`。第 2 至 5 步每次完成一步，依次完成 `s1` 至 `s4`。第 6 步调用 `history.search` 查询「长记录条目」，第 7 步调用 `history.read`，参数为 `{"ref":"r1","limit":1300}`。
3. 拦截第 8 步的模型请求。两组均无可调用工具，清单仍在。原复现中 `n=3000` 时读取回执包含唯一标记「核验结论青山绿水」，`n=3500` 时该回执变为 `omitted`，标记消失，估算用量仅 18,523 / 28,672。

**原因与修复**　[Loop](../Haharness/packages/loop/src/index.ts) 在收尾及 `summary` 恢复阶段传空工具列表，但原 [stepBudget](../Haharness/apps/chat/src/desktop/conversations.ts) 仍按整个目录预扣工具定义开销，导致 [projectSteps](../Haharness/apps/chat/src/desktop/tools.ts) 低估可用空间而省略读取回执。现由 `Loop` 向 `projectSteps(steps, tools)` 传入当前请求实际提供的工具描述列表，`stepBudget(activeTools)` 仅按实际发送的工具定义预留空间（收尾与总结恢复工具开销为 0，正常工具阶段仍按实际目录扣减）。

**验证**　[Loop 单测](../Haharness/packages/loop/test/loop.test.ts)与[Chat 任务测试](../Haharness/apps/chat/test/task.test.ts)已补 `CHAT-004` 回归用例，验证 `n=3000`/`3500` 收尾与 `n=3500` 的 `summary` 恢复均保留当前 Task（`已完成 4/6`）、按 `read-1` 配对的 `success` 读取回执及「核验结论青山绿水」，且上下文用量不超 28,672。`npm run check` 175/175 通过，`npm run test:desktop` 通过。

## CHAT-003A 研究任务的逐步进度

**2026-12-26 · [v0.0.6](../CHANGELOG.md#v006) 已发布 · Chat / Ability / Loop**　从 [CHAT-003](backlog.md#chat-003-网页来源覆盖与引用统计) 拆出。原场景中助手列出三步研究计划，交付报告时界面仍显示 0/3。

**交付**　`07e1c68` 引入[轻量 Task](../Haharness/docs/decisions/0017-manage-task.md)。模型可按稳定步骤 ID 推进、修订或取消清单。每次推理保留当前有效步骤，更新受 Loop 总预算约束。桌面在工具日志上方单独显示进度，回答结束时不自动勾选遗漏的步骤。

**验证**　见[回归场景](../Haharness/docs/evaluation.md#轻量-task-回归场景)、[收尾预算修复](#chat-004-收尾时省略刚读取的原文)及[真实模型复测](../Haharness/docs/evaluation.md#第二轮修复后真实模型复测--2026-12-26)。10 个场景中 8 个完整结项，另 2 个如实保留未结清进度。网页来源与引用统计仍由原任务跟踪。
