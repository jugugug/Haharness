# 已完成任务

[开发待办](backlog.md) · [任务流转规范](agent.md#任务流转与状态同步) · [版本记录](../CHANGELOG.md)

这里保存已完成开发并通过验收的任务。按开发完成时间归档，发布后补版本。历史验证结果只适用于当时的代码与测试范围。

## CHAT-008 Chat 回答操作与诊断入口

**2026-12-26 · 未发布 · 桌面 Chat / 回答操作与运行诊断**　原回答操作栏按单条回答状态与运行字段判断是否显示独立诊断按钮，导致四次工具调用正常完成时没有排查入口、增加修订后才出现。本次统一回答底部操作栏并固定「更多（`···`）」诊断入口，取舍见[决定 0018](../Haharness/docs/decisions/0018-running-messages.md)。

**实现与边界**

- [回答操作栏](../Haharness/apps/chat/ui/conversation.tsx)：正常已结束回答底部依次为「复制回复」「重新生成」「更多操作（`···`）」（长回答末位保留收起/展开）；移除常驻的第二个复制诊断图标及长文字，继续保留停止、截断和失败状态下适用的「继续生成」「继续任务」「重试」。
- `MoreMenu` 通过 `createPortal(..., document.body)` 渲染并按视口边界钳位定位（避免 `main { backdrop-filter }` 造成固定定位偏移），本次仅包含「复制诊断信息」；凡已结束且存在 `run.id` 的回答均显示菜单（覆盖普通聊天、深度思考、工具、Task、研究、修订、恢复、报错、主动停止、截断与意外中断），无 `run` 记录的旧版消息隐藏菜单且不显示空菜单。
- [会话管理](../Haharness/apps/chat/src/desktop/conversations.ts) 将初始 `history.save` 移至创建 `Execution` 并写入 `answer.run` 之后，避免首 250 ms 内中断丢失摘要元数据；[主进程诊断复制](../Haharness/apps/chat/ui/main.tsx) 优先复制[独立诊断记录](../Haharness/apps/chat/src/desktop/history.ts)（反馈「已复制诊断信息」），完整记录超过 14 天 / 300 条过期或因中断缺失时降级复制严格脱敏摘要（反馈「已复制诊断摘要」，不含原文、附件或密钥），无可用数据或剪贴板写入失败时如实提示（不伪造成功）。

**验证**　在[桌面操作回归](../Haharness/apps/chat/test/agent-desktop.mjs)新增 `checkDiagnostics`，并同步更新[桌面总入口](../Haharness/apps/chat/test/desktop.mjs)与[工作区回归](../Haharness/apps/chat/test/workspace.mjs)：覆盖 4 次工具调用正常完成、普通/思考/Task/研究/修订/恢复/停止/截断/报错重试（核对 `run.id` 变更）、意外中断无 `run_trace` 降级摘要、修改 `ended_at` 模拟超过 14 天过期降级摘要、无 `run` 旧消息隐藏菜单、复制失败反馈，以及深色主题 `600×480` 窄窗菜单视口内渲染（视觉复查 `build/chat008-menu-dark-narrow.png`）。`npm run check` 182/182 通过，`npm run test:desktop` 通过（`Clipboard bridge OK. Native clipboard: false`）。

**已知限制**　剪贴板测试基于主进程替身与模拟路径（`Native clipboard: false`），真机系统剪贴板实写及 150% 系统缩放待人工抽检。

## CHAT-007 Chat 统一输入与连续消息

**复审跟进**　`23b33ca` 的资料选择、排队、回滚、思考开关和纯聊天展示问题分别见[第二轮修复](backlog.md#运行中追加消息第二轮修复) CHAT-011 至 013、015 至 016。以下为首轮记录。

**2026-12-26 · 未发布 · 桌面 Chat / 统一输入与连续时间线**　原实现在生成期间将主输入框仅用于准备下一条或排队，修订本轮需另点「补充要求」打开第二输入框，提交后显示通栏标签且覆盖先前正文。与 [CHAT-006](#chat-006-harness-运行中修订任务) 联合交付统一主输入框、显式独立队列与连续气泡时间线，取舍见[决定 0018](../Haharness/docs/decisions/0018-running-messages.md)。

**实现与边界**

- **唯一主输入框与状态机**（[conversation.tsx](../Haharness/apps/chat/ui/conversation.tsx)、[main.tsx](../Haharness/apps/chat/ui/main.tsx)、[execution.tsx](../Haharness/apps/chat/ui/execution.tsx)、[style.css](../Haharness/apps/chat/ui/style.css)、[execution.css](../Haharness/apps/chat/ui/execution.css)、[workspace.css](../Haharness/apps/chat/ui/workspace.css)）：移除输入框上方整条运行控制栏、阶段文字、步数、实时时长、暂停按钮、「补充要求」按钮、第二输入框、`unsent-extra` 栏及「补充要求 / 已提交给模型」通栏（底层暂停/恢复能力、授权确认卡 `ApprovalBar`、动态圆点 `.pulse`、深度思考状态、`TaskPanel`、可展开 `RunLog`、`EvidenceList` 与 `ContextInfo` 均保留）。右下角成为唯一停止入口：空闲显示发送箭头；运行中为空或仅空白/换行显示停止方块（Enter 不触发停止）；运行中编辑有效内容显示发送箭头（Enter/点击直接追加到当前任务，带重复点击互斥保护）；资料处理中、冲突、超限或提交失败时显示原因并保留草稿，绝不误切为停止；清空或追加成功后恢复停止方块。
- **独立显式队列**：仅用户明确点击排队按钮时创建单条独立 `.queue-card`（`queued` / `held` 状态），冻结当时的文字、附件、引用、提及与思考开关，并立即释放主输入框继续追加或起草新草稿。仅在原回答正常完成时自动发送一次；停止或失败保留待发卡片；撤回、失败、完成瞬间提交、切换会话与重开均不覆盖另一份草稿，重启不自动发送、不恢复旧授权。
- **连续气泡时间线**：按「原问题 → 已展示的回答片段（`rev.before`）→ 用户追加右侧气泡（含资料与提及）→ 更新后的回答」顺序渲染；首字未出时连续展示用户气泡、不生成空回答块；仅在未提交异常时提示轻量状态，重启后顺序完全一致。侧栏本地搜索（[sidebar.tsx](../Haharness/apps/chat/ui/sidebar.tsx)）同步覆盖修订正文、旧稿与附件。

**验证**　在[桌面操作回归](../Haharness/apps/chat/test/agent-desktop.mjs)新增 `checkUnifiedComposerAndQueue` 并同步更新[桌面总入口](../Haharness/apps/chat/test/desktop.mjs)、[外观回归](../Haharness/apps/chat/test/appearance.mjs)与[工作区回归](../Haharness/apps/chat/test/workspace.mjs)：覆盖右下角状态机全转换、中文输入法合成事件、Shift+Enter 换行、重复点击防重、授权等待期间追加、冲突/失败保稿与未送达找回、首字前与输出中连续追加气泡顺序及 Task 进度联动、三路并发隔离（排队含附件 A + 主框追加 B + 草稿 C，分别测撤回/成功/失败/停止/完成瞬间竞态/切会话/重启）及 [CHAT-005](#chat-005-切换联网时输入框上移) 零位移复验（联网、研究提及、长文件名、多附件、多段 PDF、引用与独立队列卡片共存下输入框坐标与尺寸变化均为 `0.0 px`）。视觉复查 6 张明暗/窄窗截图无裁切与错位。`npm run check` 182/182 通过，`npm run test:desktop` 通过。

**已知限制**　自动化覆盖模拟网络、100% 缩放与合成输入法事件；150% 系统缩放与原生输入法仍待真机人工抽检。

## CHAT-006 Harness 运行中修订任务

**复审跟进**　`23b33ca` 的资料重放与隔离、回滚及容量预检问题分别见[第二轮修复](backlog.md#运行中追加消息第二轮修复) CHAT-009 至 011、013 至 014。以下为首轮记录。

**2026-12-26 · 未发布 · Chat / Execution / Ability / Loop / Context**　原实现中运行中补充仅支持纯文本且硬编码 2,000 字、8 次上限，并丢弃已展示正文、不传递运行中附加的文件/图片/引用/Ability 提及。与 [CHAT-007](#chat-007-chat-统一输入与连续消息) 联合完成结构化运行中任务修订，取舍见[决定 0018](../Haharness/docs/decisions/0018-running-messages.md)。

**实现与边界**

- **统一校验与原子提交**：提取共用校验模块 [validate.ts](../Haharness/apps/chat/src/desktop/validate.ts)（供 [main.ts](../Haharness/apps/chat/src/desktop/main.ts) 与 [conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 复用），取消 2,000 字与 8 次硬限制，改由普通发送校验、累计资料容量（16 片段 / 4 图 / 12,000 字）、上下文试算（含工具定义）与任务总预算（40 步 / 60 调用 / 15 分钟）共同约束。[execution.ts](../Haharness/apps/chat/src/desktop/execution.ts) 先原子校验冲突、容量与提及，再中断旧推理、取消过期确认并递增修订号；校验失败不改原任务、不扣修订预算、不自动排队。
- **可见旧稿与兼容结构**：在 [protocol.ts](../Haharness/apps/chat/src/desktop/protocol.ts) 定义结构化 `Revision`（含 `before`、`materials`、`mentions`、`submitted`）及 `revisionsOf` 兼容旧 `additions`，保持单 `[user, assistant]` 时间线配对不变。[conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 与 [recall.ts](../Haharness/apps/chat/src/desktop/recall.ts) 仅在有可见正文时记录 `before`（绝不混入内部思考、工具协议或已清除的临时输出），按 4 级预算降级与首尾摘录注入模型请求，避免无限重放；兼容重开、导出、编辑、重新生成、重试与续写，历史提及不重新授权。
- **资料复用与动态权限**：[attachments.ts](../Haharness/apps/chat/src/desktop/attachments.ts) 统一计入首轮与修订资料并支持预览选区、仅本轮/本会话复用、撤销复用与删除联动（含 `revision` 参数穿过 [preload.cts](../Haharness/apps/chat/src/desktop/preload.cts) 与 [use-chat.ts](../Haharness/apps/chat/ui/use-chat.ts)）。[permissions.ts](../Haharness/packages/ability/src/permissions.ts) 新增 `taskGrants.grant(item)` 支持运行中按目录复查授予新选中的 Ability（保留既有拒绝记录，不覆写已变更授权）；[abilities.ts](../Haharness/apps/chat/src/desktop/abilities.ts) 与 [tools.ts](../Haharness/apps/chat/src/desktop/tools.ts) 双向阻断「联网任务追加文件」与「含文件任务追加联网能力」，动态更新工具目录、URL 范围与研究预算。[loop/src/index.ts](../Haharness/packages/loop/src/index.ts) 区分用户显式拒绝与因修订取消确认，后者不永久写入 `refused`。
- **停止后自然接续**：[recall-tools.ts](../Haharness/apps/chat/src/desktop/recall-tools.ts)、[recall.ts](../Haharness/apps/chat/src/desktop/recall.ts) 与 [conversations.ts](../Haharness/apps/chat/src/desktop/conversations.ts) 在用户于停止/截断/中断后自然说出「继续」「接着上面写」时按需提供最近未完成可见草稿，不强制续写无关新问题，也不凭自然语言恢复旧联网、写入或失效资料权限。运行时指令升级为 `chat-4.7.0`（[instructions.ts](../Haharness/apps/chat/src/desktop/instructions.ts)）。

**验证**

- **离线回归**：新增 [running-revisions.test.ts](../Haharness/apps/chat/test/running-revisions.test.ts)（5 组完整集成回归）并扩展 [discovery.test.ts](../Haharness/packages/ability/test/discovery.test.ts) 与 [loop.test.ts](../Haharness/packages/loop/test/loop.test.ts)，覆盖可见旧稿与迟到增量隔离、停止后自然续写对照与一次性/已删文件阻断、文件+图片+引用组合追加与超限拦截、>2,000 字与第 10 次修订、运行中选中 `@深度研究` 对比粘贴/能力变更/拒绝后再选/双向文件冲突/失效票据、Task 分步中途改向（`完成 2/2 · 取消 1`，`9:40–10:00 共 20 分钟`）、修订期间写入防重、快速连续追加、停止与提交竞态、40 步上限、恢复中修订、跨会话与重启、导出及旧 `additions` 兼容。`npm run check` **182/182** 与本地示例全部通过。
- **真实 DeepSeek 实测**（获准上限 200 次，实际累计 **177/200** 次出站请求，仅用 `:memory:` 临时库与虚构数据，详细逐批记录见[评估说明](../Haharness/docs/evaluation.md#运行中修订任务与连续对话实测--2026-12-26)）：新增 [running-revisions-live.mjs](../Haharness/apps/chat/test/running-revisions-live.mjs) 8 个场景两批合计 **16/16** 通过（含完整连跑 **8/8**，31 次请求），覆盖普通与深度思考下的保留开头改写、运行中补文件+图卡+引用、Task 分步改向、运行中选 `@深度研究` 对比粘贴与拒批、停止后自然续写对照与修订期间记忆写入防重；同时复验 `behavior.mjs --live`（`memory-v2.6` **22/22**，0 越权、0 意外写入）、`continuity-live.mjs --live`（**5/5**）、`revision-live.mjs --live`（**4/4** + `--natural` **2/2**）。另有 `task-live.mjs --live` 5 场景抽测（30 次请求）中 2 项零重试通过、2 项在模型参数纠偏后达成准确终态、`post-complete-add` 因模型自动结项后重建耗尽修订步数并如实汇报未结清，详见评估说明。

**已知限制**　真实模型在多步 Task 改向时偶发参数传错并触发工具校验自恢复（消耗步数）；小样本实测无法保证所有自然措辞下模型选择完全稳定。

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
