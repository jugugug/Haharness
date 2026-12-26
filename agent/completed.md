# 已完成任务

[开发待办](backlog.md) · [任务流转规范](agent.md#任务流转与状态同步) · [版本记录](../CHANGELOG.md)

这里保存已完成开发并通过验收的任务。按开发完成时间归档，发布后补版本。历史验证结果只适用于当时的代码与测试范围。

## CHAT-005 切换联网时输入框上移

**2026-12-26 · 未发布 · 桌面 Chat / 输入体验**　固定窗口和草稿反复切换「联网」时，首页字标与输入框上下跳动，已有对话消息可视区缩小、底部正文随之移动。首轮修复见 `472c750`，独立审查后补充修复排队/撤回时的资料卡片位移。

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

**验证**　见[实现与回归](../Haharness/docs/task-plan.md#实施与第二轮修复记录2026-12-26)及[真实模型复测](../Haharness/docs/evaluation.md#第二轮修复后真实模型复测--2026-12-26)。10 个场景中 8 个完整结项，另 2 个如实保留未结清进度。网页来源与引用统计仍由原任务跟踪。
