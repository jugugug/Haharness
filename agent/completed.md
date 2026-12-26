# 已完成任务

[开发待办](backlog.md) · [任务流转规范](agent.md#任务流转与状态同步) · [版本记录](../CHANGELOG.md)

这里保存已完成开发并通过验收的任务。按开发完成时间归档，发布后补版本。历史验证结果只适用于当时的代码与测试范围。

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

**验证**　见[实现与回归](../Haharness/docs/task-plan.md#实施与第二轮修复记录2026-12-26)及[真实模型复测](../Haharness/docs/evaluation.md#第二轮修复后真实模型复测--2026-12-26)。10 个场景中 8 个完整结项，另 2 个如实保留未结清进度。网页来源与引用统计仍由原任务跟踪。
