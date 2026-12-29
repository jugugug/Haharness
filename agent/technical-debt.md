# 技术债

[协作规范](agent.md) · [开发待办](backlog.md) · [已确认计划](../Haharness/docs/roadmap.md)

这里保留以后可能用得上的工程证据，让负责人能集中判断当前交付。入册不代表排期、授权改动或阻塞验收。只在审查或重访相关模块时按需查看。

## 如何维护

- 只记有具体影响或复查线索的发现。用稳定编号 `TD-NNN`，写清归属、观察依据、暂缓原因和重看条件。区分已复现的小缺陷、测试缺口与推测的风险。纯风格偏好可略过。
- 同一问题补充原条目。实际影响扩大、违反明确验收约定或出现数据与安全风险时，及时报告，需跟进的把正文移到[开发待办](backlog.md)，原编号留链接。是否排期由负责人决定。
- 已解决或已失效时，在原编号下简记结论和验证依据。无需每轮重新列出存量技术债。

## TD-001 Task 防重的等价操作

**已复现的小缺陷 · Ability / Manage**　[任务管理器](../Haharness/packages/ability/src/manage/task.ts)按参数签名和版本识别重复操作。给「核对安排」追加「确认地点」，把标题设回原值，再重复追加，会得到两个同名步骤。连续提交 `确认地点` 和 `确认地点|` 也能产生相同结果。

完全相同的连续追加已能拦截。若日常任务出现重复步骤或调整防重逻辑，再核对解析后的参数和更新前后的实际状态。保留真实改动后有意添加同名步骤的能力。

## TD-002 溢出测试未覆盖建单后的边界

**测试缺口 · Chat / Context**　[离线用例](../Haharness/apps/chat/test/task.test.ts)使用 8000 个「字」，首次模型请求前就已溢出，无法验证已创建的清单放不下时的处理。独立离线复测中，6080 字样例保留了紧凑清单，6090 字样例建单后显式报 `CONTEXT_OVERFLOW`。实现符合预期，字数仅是当时样例。

下次调整最小清单或必要材料预算时，可让测试先确认建单成功，再分别验证紧凑清单的步骤状态和确实容纳不下时的错误。

## TD-003 Task 实测断言的证明范围

**测试改进 · Chat / 行为评估**　[实测脚本](../Haharness/apps/chat/test/task-live.mjs)中，两个快照可能只是建单和结项，清单标题存在也无法证明进度正确。其他工具有调用记录不能证明读取成功。长链场景记录了压缩次数，仍需结合轨迹判断是否触发压缩。

现有轨迹可供人工核验。若以后依赖自动判分验收这些行为，再按场景核对中间进度、请求中的步骤状态、读取结果及实际压缩情况。允许合理合并步骤。

## TD-004 运行中追加的容量预检、工具结果预估与最终请求的预算口径

**部分已修复 · Chat / Loop / Context**　[CORE-008](completed.md#core-008-上下文与执行预算) 已合并容量、输出预留、分组和步骤提示。桌面通过 [installContext](../Haharness/packages/context/src/index.ts) 复用同一估算器。[追加预检](../Haharness/apps/chat/src/desktop/conversations.ts)与[正式请求](../Haharness/apps/chat/src/chat.ts)共用 [Chat 预算](../Haharness/apps/chat/src/budget.ts)和 [Loop 剩余额度](../Haharness/packages/loop/src/index.ts)。

**2026-12-27 已修复**　旧版在有历史摘录或改过记忆后恢复时可能先中断、再溢出，且默认计数器会提前省略放得下的原文。处理与回归见 [CORE-011](completed.md#core-011-追加预检与回执容量)。

**2026-12-27 已修复（MODEL-001 第二阶段）**　普通多轮对话中，[stepRoom](../Haharness/apps/chat/src/budget.ts) 在 `forResults` 试算工具回执时同步通过 `planRequest` + `createBuilder(counter)` 核对早期历史摘录能否共存。完整回执与摘录能共存时保留原文不提前省略；回执挤占摘录时由 `projectResults` 优先缩减较早工具组或回执正文并保留调用配对，使有效摘录与请求继续执行；最小必要内容仍放不下时显式报 `CONTEXT_OVERFLOW`。已在 Flash（`32,768 / 4,096`）与 Pro（`65,536 / 8,192`）两套预算下由 [model-selection.test.ts](../Haharness/apps/chat/test/model-selection.test.ts) 覆盖全部三类边界并通过，同时保留 [CORE-011 临界回归](../Haharness/docs/evaluation.md#组件收尾回归)。

**剩余边界**　工具仍在执行时只有占位回执，预检也无法预知真实模型用量。旧宿主若绕过 `installContext` 只注册自定义构建器，或仅提供调用视图，同步预检仍使用默认字节计数。预检不得执行工具、变更授权或中断原任务。正式请求仍须检查是否溢出。

**重评条件**　有新增计数器或宿主时验证其是否走同一装配入口。若复现误拒、受理后溢出或关键结果被错误省略，按实际缺陷转待办。保留[运行中修订回归](../Haharness/apps/chat/test/running-revisions.test.ts)、[自定义计数器集成测试](../Haharness/apps/chat/test/discovery.test.ts)和[临界值测试](../Haharness/packages/context/test/projection.test.ts)。既有 [CHAT-004](completed.md#chat-004-收尾时省略刚读取的原文) 和 [CHAT-014](completed.md#chat-014-新增研究能力时容量预检漏算) 继续按原标准回归。

## TD-005 召回恢复失败后的局部状态

**复用边界 · Memory**　[restore](../Haharness/packages/memory/src/recall-tools.ts) 逐条校验并签发引用。前项已触发 `onLocalOnly` 或登记引用、后项版本失效时，前项副作用可能保留。当前 Chat 遇错终止恢复，尚无继续使用残留引用的证据。若支持原地重试或第二个宿主，先全量验证再提交，覆盖两条证据中第二条失效时的回调及引用表。

## TD-006 研究工作区的网页引用和进度契约

**复用边界 · Ability / Chat**　[研究工作区](../Haharness/packages/ability/src/research.ts) 可按 URL 记录已读页，但 `research.sources` 和 `recent()` 只统计有 ref 的页面。进度依赖宿主先调用 `started()`，无效 URL 可能使验证流程在写入引用片段后抛错。[Chat](../Haharness/apps/chat/src/desktop/tools.ts) 查别名时规范化网址，传入工作区时使用原值。现有 DeepSeek 返回规范化 URL，桌面也提供引用与启动事件。增加提供方或独立复用时检查缺 ref、混合大小写域名、非法地址与未初始化进度，并验证失败不留下部分写入。

## TD-007 自定义查找回执的兼容性

**潜在风险 · Ability**　[agentAccess.project](../Haharness/packages/ability/src/session.ts) 按 Loop 的 JSON 回执格式读取状态与命中项。自定义宿主若传纯文本或缺少 hits 的成功结果可能抛错。当前 Loop 固定生成结构化回执。引入新协议时校验格式，错误回执应安全省略，不重放过期结果。

## TD-008 动态来源与预算下调

**潜在风险 · Chat / Loop**　[提交修订](../Haharness/apps/chat/src/desktop/conversations.ts) 时先修改本轮资料范围再授予提及能力。若动态目标在复查时消失，授权异常可能留下局部改动。另有 [remainingBudget](../Haharness/packages/loop/src/index.ts) 在动态上限低于已用额度时可能返回负值。当前来源固定、研究上限只增加。开放动态撤销或缩减资源时分别验证授权失败前后文件可见性不变、余额最低为零且不重置消耗。

## TD-009 Chat 对具体工具标识和显示名称的依赖

**维护风险 · Chat**　[工具策略](../Haharness/apps/chat/src/desktop/tools.ts) 根据 `web.search` 和 `web.read` 识别联网与校验参数，按“联网搜索”标题定位待更新记录。[预算提示](../Haharness/apps/chat/src/budget.ts) 识别 `agent.find`。当前名称固定，保留显式校验。新增同类提供方或调整显示名称时复核工具元数据与调用 ID 的映射，重点验证权限、URL 限制与界面操作记录。

## TD-010 数学公式朗读仍会外发 LaTeX 隐藏注释

**已复现的小缺陷 · Chat / TTS**　[语音正文提取](../Haharness/apps/chat/src/desktop/speech-text.ts)复用 `remark-parse` + `remark-gfm` + `remark-math` + `remark-rehype` 语法树提取可见正文，但未经过 `rehype-katex` 渲染。当回答中的行内或块级数学公式（`$...$` / `$$...$$`）包含未转义的 LaTeX `%` 行注释（如 `$$x + 1 % HIDDEN-TEX-COMMENT\n$$`）时，界面通过 [answers.tsx](../Haharness/apps/chat/ui/answers.tsx) 的 KaTeX 渲染不会展示注释内容，而 `speech-text.ts` 将 `language-math` 节点按原样代码文本保留，导致注释文本仍会随 TTS 请求外发。

当前暂缓改动以控制 `speech-text.ts` 复杂度、避免在主进程引入 KaTeX 渲染或手写 TeX 词法解析。重看条件：后续完善数学公式朗读体验或用户反馈公式朗读带出 `%` 注释时，针对 `language-math` 节点单独处理未转义 `%` 注释（保留 `\%` 字面量）并补充针对性单测与实际 TTS 请求体回归。

## TD-011 指定累计预算却未提供台账时上限失效

**已离线复现 · 联调脚本**　[五阶段实测](../Haharness/apps/chat/test/model-001-live.mjs) 只在提供 `--ledger` 时检查累计预算。仅传 `--budget=1 --cap=5` 时，模拟账户检查实际触发 3 次请求。当前单批请用 `--cap` 限制请求。下次改动计量时，缺少台账应明确拒绝累计参数或采用更小上限，补充首次请求前与批内拦截测试。

## TD-012 并发批次共用台账会超支和漏记

**已离线复现 · 联调脚本**　[计量与写入](../Haharness/apps/chat/test/model-001-live.mjs) 在批次开始时读取余额度，结束时原子替换文件。两个隔离执行单元同时读取同一台账，上限 3，合计触发 6 次模拟请求，最终只记 3 次。当前同一台账仅串行运行，中断后先核账。下次需要并发联调前，考虑独占批次或在请求前原子预留额度，验收并发总量不超限、记录不丢失及中断恢复。两项均不影响桌面聊天，暂不改代码。

## TD-013 多条超长网址挤占网页搜索摘要

**已离线复现 · Ability / 网页搜索 · 2026-12-29**　在 [CHAT-019](completed.md#chat-019-联网与附件共存) 的 `908ce7e` 上模拟 6 条搜索结果，每条含 40 字中文标题、900 字中文摘要和约 900 字符的网址。[网页工具](../Haharness/packages/ability/src/web.ts) 为满足 6,000 字节上限，先缩短正文再减少来源，减少来源后未重新利用剩余空间。首屏及按 `nextOffset` 翻页均只返回 1 个正文字符，保留 5 条来源。网址约 90 字符的对照组每页返回 800 字。

**暂缓与复查**　多条网址同时极长时才复现，常规搜索和按引用读取网页可用，不阻塞 v0.1.0。下次调整搜索结果预算或实际遇到连续短页时，补充[分页回归](../Haharness/apps/chat/test/web-attachments.test.ts)，检查减少来源后能否用剩余空间返回可读摘要、翻页无遗漏或重复、来源可定位且单次结果不超预算。
