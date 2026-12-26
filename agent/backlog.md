# 开发待办

[当前交接](handoff.md) · [已确认计划](../Haharness/docs/roadmap.md) · [行为评估](../Haharness/docs/evaluation.md) · [技术债](technical-debt.md)

这里追踪需要跨版本保留的问题。记录待办不代表已排期。新条目使用稳定编号，写明影响、复现条件、已知证据和验收标准。复现后更新原条目，修复后附回归测试和提交，发布后移至已完成并链接版本。

## CHAT-001 隔轮追问图片时可能凭空回答

**已复现，待处理 · v0.0.5 · Chat / Context / 附件**

用户问「这个图片的主题色是什么」，期望助手沿用正在讨论的图片。曾出现先说看不到图、随后又描述颜色的回答。单靠文字答对无法证明模型看到了原图。

**复现**　在临时会话中关闭联网，上传[蓝底白字卡片](../Haharness/apps/chat/test/fixtures.mjs)，允许本会话复用。首轮只问文字，确保历史只有 KITE 839、没有颜色。中间加一轮「谢谢」，再用上面的原句追问。对照组分别省去中间一轮，或明确要求「请重新打开最初上传的那张图，核对主题色」。

**证据**　DeepSeek Flash、chat-4.1.3 三组各重复三次。紧邻追问和明确要求重看均 3/3 收到图片且答对。隔轮原句 0/3 取图，分别回答蓝、黄、绿。工具可用。另一次明明说过底色蓝，却误称先前说字是蓝色。小样本只说明存在问题。现有[连续对话测试](../Haharness/apps/chat/test/continuity-live.mjs)覆盖明确重读，未覆盖隔轮自然指代。

**验收**

- 唯一可用图能自然承接，同一句话紧邻和隔轮均能核对原图。检查模型请求的图像、工具轨迹、界面「已重新附带」和答案，不把猜中当成功。
- 仅有文字时说明依据，不虚构看图经历或上一轮说法。多个候选无法区分时先澄清。
- 仅本轮、关闭复用、已删除、联网和其他会话均不得绕过授权重发。补离线边界测试及重复实测，分别记录取图率和回答准确性。

排查从[资料选择](../Haharness/apps/chat/src/desktop/attachments.ts)、[上下文组装](../Haharness/apps/chat/src/desktop/conversations.ts)和[模型指令](../Haharness/apps/chat/src/desktop/instructions.ts)开始。解决方案尚未确定。

## CHAT-002 历史概览的引用编号可能过密

**已观察，待评估 · Chat / 消息展示**

用[历史浏览实测](../Haharness/apps/chat/test/recovery-live.mjs)生成 40 条发言并询问发过哪些消息。概览按主题分组后，模型有时在每条后连续标出 8 至 10 个来源，影响阅读。后续评估在不丢失可核验来源的前提下收起连续编号，展开后仍应能逐条定位。未确认排期。

## CHAT-003 研究计划进度与来源覆盖

**计划进度部分已完成本地实现与实测，Web 部分仍待评估 · Chat / Ability / Loop / Web**

2026-12-26 已在 `dev/desktop-appearance` 本地完成[轻量 Task](../Haharness/docs/task-plan.md)及第二轮边界修复（见[决定 0017](../Haharness/docs/decisions/0017-manage-task.md)与[当前交接](handoff.md)）：`manage/task` 提供稳定步骤 ID、合并推进、已完成步骤防改名、动作级连续防重与单一 ID 严格校验；Chat 将当前有效 Task 纳入必要上下文预算并动态压缩可裁剪工具历史（极端压力下先降级为紧凑表达，物理放不下时显式报 `CONTEXT_OVERFLOW` 绝不静默丢失）；前端独立呈现可折叠清单并在未结清时如实标明“回答已结束，步骤未结清”。离线回归 173/173（含极限压力、研究修订与恢复测试）及 Electron 桌面回归均通过；首轮 DeepSeek 实测记录见[轻量 Task 评估](../Haharness/docs/evaluation.md#轻量-task-行为实测--2026-12-26)。**来源覆盖、链接读取与引用统计仍未排期，本条保持打开直至 Web 部分完成评估与修复。**

[研究实测](../Haharness/docs/evaluation.md)中，此前曾出现模型自行改写 URL 被拒、网页检索失败和链接片段造成引用漏计。已有编号读取和唯一同页匹配，禁止放宽到任意同域网址。后续复验 Web 部分时仍使用无预选的公开研究任务，对照原始报告链接、成功读取、匹配摘录与实际计划更新，确保来源缺失时说明局限、不把网页摘要称为全文，跟踪重读、拒绝与费用。

## 已完成

### CHAT-004 收尾时省略刚读取的原文

**[v0.0.6](https://github.com/jugugug/Haharness/releases/tag/v0.0.6) 已修复 · Chat / Loop / Context**　历史读取成功，最后一次模型请求却拿不到刚读到的依据。修复见 `07e1c68`，已通过离线回归。

**复现**　在[任务集成测试](../Haharness/apps/chat/test/task.test.ts)同类的内存会话中开启历史引用，用模拟模型和实际 Loop。

1. 旧会话用户消息为 `'长记录条目' + '字'.repeat(400) + '核验结论青山绿水' + '文'.repeat(1000)`，回复为 `'答'.repeat(1500)`。新会话发送 `'核对长记录' + '字'.repeat(n)`。
2. 第 1 步创建「核对安排」，步骤为 `一|二|三|四|五|六`。第 2 至 5 步每次完成一步，依次完成 `s1` 至 `s4`。第 6 步调用 `history.search` 查询「长记录条目」，第 7 步调用 `history.read`，参数为 `{"ref":"r1","limit":1300}`。
3. 拦截第 8 步的模型请求。两组均无可调用工具，清单仍在。原复现中 `n=3000` 时读取回执包含唯一标记「核验结论青山绿水」，`n=3500` 时该回执变为 `omitted`，标记消失，估算用量仅 18,523 / 28,672。

**原因与修复**　[Loop](../Haharness/packages/loop/src/index.ts) 在收尾及 `summary` 恢复阶段传空工具列表，但原 [stepBudget](../Haharness/apps/chat/src/desktop/conversations.ts) 仍按整个目录预扣工具定义开销，导致 [projectSteps](../Haharness/apps/chat/src/desktop/tools.ts) 低估可用空间而省略读取回执。现由 `Loop` 向 `projectSteps(steps, tools)` 传入当前请求实际提供的工具描述列表，`stepBudget(activeTools)` 仅按实际发送的工具定义预留空间（收尾与总结恢复工具开销为 0，正常工具阶段仍按实际目录扣减）。

**验证**　[Loop 单测](../Haharness/packages/loop/test/loop.test.ts)与[Chat 任务测试](../Haharness/apps/chat/test/task.test.ts)已补 `CHAT-004` 回归用例，验证 `n=3000`/`3500` 收尾与 `n=3500` 的 `summary` 恢复均保留当前 Task（`已完成 4/6`）、按 `read-1` 配对的 `success` 读取回执及「核验结论青山绿水」，且上下文用量不超 28,672。`npm run check` 175/175 通过，`npm run test:desktop` 通过，同步更新[交接](handoff.md)。
