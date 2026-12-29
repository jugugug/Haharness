# 开发待办

[当前交接](handoff.md) · [已完成任务](completed.md) · [开发计划](../Haharness/docs/roadmap.md) · [技术债](technical-debt.md)

这里只保留待开发和开发中的任务。登记不代表已排期。接手、拆分和归档按[任务流转与状态同步](agent.md#任务流转与状态同步)执行。复杂任务按[专项计划管理](agent.md#专项计划管理)链接实施方案，阶段进度在本页更新。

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
| [五 综合评估与收尾](plans/CHAT-017-conversation.md#五-综合评估与收尾) | A1+A2 实测完成，待产品验收 | 离线全量回归通过（`npm run check` 317/317、`behavior.mjs --offline --model=all` Flash/Pro 各 36/36、`test:desktop` 通过）；已完成评估脚本正式桌面上下文计量修正（`1eb43b9`）及授权 A1+A2 真实 DeepSeek 双模型对照（`thinkingEffort=off`，133/160 次请求、实扣 `1.67 / 3.00 CNY`），详见[评估记录](../Haharness/docs/evaluation.md#chat-017-通用对话体验优化阶段一请求检查与基线离线对照)与本地完整报告，待负责人审阅实测发现后再决定是否定点微调及归档 |

**验收边界**　没有证据支持的改动可保留现状并记录依据。本轮 A1+A2 真实模型对照授权已执行完毕且未改动生产代码，不延续至其他批次；待负责人审阅实测报告后决定后续收尾。下列三项仍独立排期。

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
