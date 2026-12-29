# 开发待办

[当前交接](handoff.md) · [已完成任务](completed.md) · [开发计划](../Haharness/docs/roadmap.md) · [技术债](technical-debt.md)

这里只保留待开发和开发中的任务。登记不代表已排期。接手、拆分和归档按[任务流转与状态同步](agent.md#任务流转与状态同步)执行。复杂任务按[专项计划管理](agent.md#专项计划管理)链接实施方案，阶段进度在本页更新。

## CHAT-020 高强度思考在普通对话中提前超时

**开发中（待最终复审） · Chat 桌面 / DeepSeek**　分支 `dev/chat-020`（基于 `dev/chat-019` 的 `60d291f`）。普通联网对话选 Pro 最高思考，核实资料时出现「当前要求执行超时，可继续任务」。目标是在保留停滞超时、主动停止和任务总上限的前提下，让仍在正常推进的高/最高思考长回答有时间完成；自动选择思考强度不在范围内。已完成超时策略调整、虚拟时钟复现与回归验证，保留待最终复审。

**已复现**　在 `c4b25c9`（以及 `60d291f` 基线复现）用内存 SQLite、模拟模型和网页、虚拟时钟运行桌面 `Conversations.ask`。Pro、`max`、普通联网，首次推理 100 秒，搜索一次后再推理 79 秒成功，改为 81 秒即返回上述提示。[Loop 的当前要求计时](../Haharness/packages/loop/src/index.ts)覆盖多次推理及工具执行。另有独立的 [DeepSeek 流式请求](../Haharness/packages/model/src/deepseek/chat.ts) 180 秒总时限，不能仅调整其中一处就认定长流已解决。

**已实施改动**　① [budget.ts](../Haharness/apps/chat/src/budget.ts) 与 [chat.ts](../Haharness/apps/chat/src/chat.ts) 将普通对话高、最高思考档（`high` / `max`）单次用户要求执行上限调整为 600 秒（10 分钟），沿用任务累计 900 秒（15 分钟）硬上限，关闭/低档保持 180 秒、深度研究独立预算（1,200 秒 / 2,700 秒）不变；② [sse.ts](../Haharness/packages/model/src/sse.ts)、[functions.ts](../Haharness/packages/model/src/functions.ts)、[transport.ts](../Haharness/packages/model/src/deepseek/transport.ts) 与 [deepseek/chat.ts](../Haharness/packages/model/src/deepseek/chat.ts) 将高/最高思考档的 DeepSeek 流式请求改为连续 180 秒无有效进展（非空白推理、正文或工具调用增量）才判定 `MODEL_TIMEOUT`，空包与保活不续期，进展不刷新当前要求和任务总时限，关闭/低档及非流式保持原固定总超时，用户停止立即生效；同步更新 [model README](../Haharness/packages/model/README.md) 与 [决定 0014](../Haharness/docs/decisions/0014-revision-budget.md) 时限说明。

**验证**　在 [stream.test.ts](../Haharness/packages/model/test/stream.test.ts) 与 [thinking-timeout.test.ts](../Haharness/apps/chat/test/thinking-timeout.test.ts) 使用虚拟时钟、内存 SQLite 与模拟流式响应验证：两次推理合计超过 180 秒（含原 100s+81s 复现）完成；单次持续有效输出超过 180 秒完成且 600 秒单次上限有效；仅保活/停滞满 180 秒超时；用户停止立即生效；运行中追加仅刷新 600 秒要求上限且持续输出受 900 秒任务总上限约束；自动恢复不重置已用预算；等待授权不消耗时钟；关闭/低思考档与深度研究无回归。离线 `npm.cmd run check` **344 / 344** 与本地示例通过，`npm.cmd run test:desktop` 全量 Electron 回归通过（`2m21s`）。全程未调用真实付费模型、未访问日常会话库。

## MEM-003 记忆写入与模型职责

**开发中（待复审） · v0.1.0 · Memory / Chat**　沿用 `dev/chat-017`，复现基线 `981a1a4` / 起始提交 `d8bfc9a`。承接 [CHAT-017](#chat-017-通用对话体验优化) 复审，遵循[决定 0024](../Haharness/docs/decisions/0024-model-judgment.md)。已完成全部六项场景及最终「关于你」共同维护简化（`chat-7.2.0` / `memory-v5.1`，两轮生产代码净减 105 行）与离线/双模型模拟/对话基线/Electron 桌面全量回归，见[MEM-003 离线与桌面验收](../Haharness/docs/evaluation.md#mem-003-记忆写入与模型职责验收离线与模拟)，保留待最终复审与后续真实模型授权核验。以下为本次完整范围，沿用现有工具和确认流程。

**复现与验收**　以下问题用临时 SQLite 和模拟工具调用复现。对照时检查实际传给模型的内容、可用工具、确认结果和最终存储。

| 场景 | 要达到的结果 |
| --- | --- |
| ① 自然概括 | [简介和按需记忆](../Haharness/packages/memory/src/memory-tools.ts) 的创建与更新均允许省略 `quote`。去掉字符重合率、连续字对及数字和英文必须逐字出现的语义门槛。获准时「不喜欢绕弯子」可概括为「偏好直接表达」，「八点」可写成「8 点」。模型负责忠实表达主语、否定和限定条件。 |
| ② 保存与更正授权 | 「请把我的职业方向更新成产品架构师」不因礼貌词、标点或截取位置失败。关闭自动了解后，明确的自然表达仍有提出变更的途径，普通陈述不得自动落库。模型选择操作，宿主核实授权。不能靠新增正则或信任模型自报 `explicit` 放行。 |
| ③ 共同维护「关于你」 | 最终简化确认：「关于你」由用户与 AI 共同维护，取消[简介](../Haharness/packages/memory/src/notebook.ts)手改分句锁定、文字锚点与已删分句拦截（移除 `manualSegments`、`missingManual`、`editedByUser`、`removedByUser` 等）。开启自动了解时，AI 以最新简介为基础自然补充、修改与更新过时信息（含用户手填的职业与偏好），无需弹窗；用户删除的信息隔离已失效旧来源且允许后续新消息重新记录；整体清空简介、关闭自动了解及按需记忆手改继续复用[已有确认框](../Haharness/apps/chat/ui/execution.tsx)，拒绝或版本变化均不写入。 |
| ④ 单条遗忘 | 「请把星舟那条记忆删掉」与「删除星舟这条记忆」都能进入[已有确认框](../Haharness/apps/chat/ui/execution.tsx)。移除 `canForget` 对用户句式和目标词的重复裁决。模型查找、选择单条记录，目标不明先澄清。宿主校验本轮签发的引用和版本，确认后仅删除展示的那条。拒绝、过期、无确认均不删。 |
| ⑤ 运行中追加与来源 | 首问「写篇文章」，运行中追加「请记住，星舟项目代号是云帆」。[记忆工具](../Haharness/apps/chat/src/desktop/tools.ts) 要能使用实际送达的追加消息，自动了解开关两态均测。由宿主关联原始消息或对应修订。未送达草稿、旧回答、附件、网页、工具结果不得充当用户指令。保留同轮防重和撤销能力。 |
| ⑥ 工具发现说明 | 仅放宽 [discoveryHint](../Haharness/apps/chat/src/budget.ts) 及相关说明中的固定顺序。无日历工具时，模型仍能查已授权的日程记忆并如实区分来源。保留业务工具发现，不强制查记忆，不写日程特判。 |

**保持不变**　个人记忆、自动了解、历史引用三开关，自定义指令仅用户维护，明确拒记、敏感信息、引文与代码块隔离，简介完整可见性、版本冲突及同源失效处理。去掉强制举证后仍须兼容旧记录和本地溯源。不得把整轮对话复制到依据字段，不得用旧来源复活已删资料。用编辑、删除、重开临时库和新会话回查验证。

**收尾**　程序回归核验授权和真实副作用。误认他人、反转否定等纳入模型行为评估，不要求宿主逐句纠错。同步工具契约、运行时指令版本、测试及评估说明。按[日常验证](delivery.md#日常验证)运行全量离线、双模型模拟、对话基线及桌面回归。只做本地提交，交付复审，未获新授权不跑真实模型。

**不做**　不加新分类器、后台模型、语言解析器、相似度替代算法或通用审批框架。不改缓存、续写、上下文预算、前端布局或核心架构。

## CHAT-017 通用对话体验优化

**开发中 · v0.1.0 · Chat**　开发分支 `dev/chat-017`，起点为记忆专项结项提交 `2d10026`（计划登记 `82327c8`）。见[专项计划](plans/CHAT-017-conversation.md)、[产品目标](../Haharness/docs/product.md#通用对话体验目标)与[阶段一基线记录](../Haharness/docs/evaluation.md#chat-017-通用对话体验优化阶段一请求检查与基线离线对照)。

用户说「先讨论，别动手」时能得到有判断的建议。追问「你确定吗」时，助手复核依据。之后说「用第二个，只改时间」时，助手能接上具体方案并保留其他约束。简单交流直接自然，执行任务时按需查证、如实报告。

现有指令分散在多处，长对话可能只保留用户摘录，工具目录也可能与当步实际提供的工具不同。先检查实际请求，再判断这些机制对体验的影响。具体改法和验收见下表，进度只在此处维护。

| 阶段 | 状态 | 验收依据 |
| --- | --- | --- |
| [一 请求检查与评估基线](plans/CHAT-017-conversation.md#一-请求检查与评估基线) | 已完成 | [conversation-baseline.mjs](../Haharness/apps/chat/test/conversation-baseline.mjs) 覆盖三组场景与 Flash/Pro 基线，已记录于[评估基线](../Haharness/docs/evaluation.md#chat-017-通用对话体验优化阶段一请求检查与基线离线对照) |
| [二 对话行为与系统指令](plans/CHAT-017-conversation.md#二-对话行为与系统指令) | 已完成 | 升级至 `chat-7.0.0`，[conversation.test.ts](../Haharness/apps/chat/test/conversation.test.ts) 与 `npm run check`（313/313）、`behavior.mjs --offline --model=all`（Flash/Pro 各 36/36）通过 |
| [三 多轮上下文](plans/CHAT-017-conversation.md#三-多轮上下文) | 已完成 | 长历史按轮次有序保留用户约束、非权威助手方案要点与 `recall.search(scope="current")` 回查路径，不扩大窗口；`npm run check`（315/315）通过 |
| [四 工具与执行反馈](plans/CHAT-017-conversation.md#四-工具与执行反馈) | 已完成 | 当步实际工具贯穿 `prepare`/预检/`projectSteps` 与指令生成，收尾步 `badToolRefs` 10/11→0 且 `system` 降约 57%–61%；`npm run check`（317/317）通过 |
| [五 综合评估与收尾](plans/CHAT-017-conversation.md#五-综合评估与收尾) | A1+A2 实测完成，待产品验收 | 离线全量回归通过（`npm run check` 317/317、`behavior.mjs --offline --model=all` Flash/Pro 各 36/36、`test:desktop` 通过）；已完成评估脚本正式桌面上下文计量修正（`1eb43b9`）及授权 A1+A2 真实 DeepSeek 双模型对照（`thinkingEffort=off`，133/160 次请求、实扣 `1.67 / 3.00 CNY`），详见[评估记录](../Haharness/docs/evaluation.md#chat-017-通用对话体验优化阶段一请求检查与基线离线对照)与本地完整报告，复审后续见下方验收边界 |

**验收边界**　A1+A2 授权已结束。复审后的记忆写入和工具说明调整由 [MEM-003](#mem-003-记忆写入与模型职责) 跟进，本项保留待验收。下列三项仍独立排期。

## CHAT-001 隔轮追问图片时可能凭空回答

**待开发 · 已复现 · v0.0.5 · Chat / Context / 附件**

用户问「这个图片的主题色是什么」，期望助手沿用正在讨论的图片。曾出现先说看不到图、随后又描述颜色的回答。单靠文字答对无法证明模型看到了原图。

**复现**　在临时会话中关闭联网，上传[蓝底白字卡片](../Haharness/apps/chat/test/fixtures.mjs)，允许本会话复用。首轮只问文字，确保历史只有 KITE 839、没有颜色。中间加一轮「谢谢」，再用上面的原句追问。对照组分别省去中间一轮，或明确要求「请重新打开最初上传的那张图，核对主题色」。

**证据**　DeepSeek Flash、chat-4.1.3 三组各重复三次。紧邻追问和明确要求重看均 3/3 收到图片且答对。隔轮原句 0/3 取图，分别回答蓝、黄、绿。工具可用。另一次明明说过底色蓝，却误称先前说字是蓝色。小样本只说明存在问题。现有[连续对话测试](../Haharness/apps/chat/test/continuity-live.mjs)覆盖明确重读，未覆盖隔轮自然指代。

**验收**

- 唯一可用图能自然承接，同一句话紧邻和隔轮均能核对原图。检查模型请求的图像、工具轨迹、界面「已重新附带」和答案，不把猜中当成功。
- 仅有文字时说明依据，不虚构看图经历或上一轮说法。多个候选无法区分时先澄清。
- 仅本轮、关闭复用、已删除、联网和其他会话均不得绕过授权重发。补离线边界测试及重复实测，分别记录取图率和回答准确性。

排查从[资料选择](../Haharness/apps/chat/src/desktop/attachments.ts)、[上下文组装](../Haharness/apps/chat/src/desktop/conversations.ts)和[模型指令](../Haharness/apps/chat/src/desktop/instructions.ts)开始。解决方案尚未确定。

## CHAT-002 历史概览的引用编号可能过密

**待开发 · 待评估 · Chat / 消息展示**

用[历史浏览实测](../Haharness/apps/chat/test/recovery-live.mjs)生成 40 条发言并询问发过哪些消息。概览按主题分组后，模型有时在每条后连续标出 8 至 10 个来源，影响阅读。后续评估在不丢失可核验来源的前提下收起连续编号，展开后仍应能逐条定位。未确认排期。

## CHAT-003 网页来源覆盖与引用统计

**待开发 · 待评估，未排期 · Chat / Web**　[研究实测](../Haharness/docs/evaluation.md#ability-发现与按需行动--2026-12-25)曾出现模型改写网址被拒、检索失败和链接片段导致引用漏计。已有编号读取和唯一同页匹配，仍需核对漏计范围。进度问题已拆分至 [CHAT-003A](completed.md#chat-003a-研究任务的逐步进度)。

**复现与验收**　用不预选来源的公开研究问题，对照报告中的原始链接、实际读取结果、匹配摘录和最终引用。检查包含片段的链接和失败读取，记录重读、拒绝与费用。不得放宽到任意同域网址。来源缺失时应说明局限，摘要不能算作已阅读全文。真实模型调用需另获当轮授权。
