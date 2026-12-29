# Haharness 的工程边界

本页描述当前实现。了解边界的来由可查[设计取舍](principles.md)与[决策记录](decisions/README.md)。后续改动见[开发计划](roadmap.md)。

整个产品共用一个 npm 工作区、一份锁文件和一套 TypeScript 基础配置。工作区发现 `apps/*` 和 `packages/*`。

在工程目录使用 `npm run haharness` 完成构建并启动 Electron。主进程和 React 渲染进程随应用一起启动，通过预加载桥通信，不依赖本机 HTTP 服务。命令行 Chat 是可选入口。

渲染进程的[顶栏、导航和工作区](../apps/chat/ui/main.tsx)共享明暗主题。侧栏宽度、宽窗收放和主题沿用本地外观偏好。窄窗浮层仅存在于当前窗口状态。[界面约定](decisions/0012-desktop-appearance.md)

## 声明与调用

[Hacore](../packages/hacore/README.md) 的 Capability 连接输入输出与单个实现。可选的 `assemble` 同时收集多来源 `Point<T>` 声明。来源负责定义，使用方持共享契约查询。目录和调用视图按宿主隔离。桌面启动时装配来源，每个任务绑定自己的工具和状态，原始目录不进入模型请求。重构动机与完整调用链见 [0019](decisions/0019-discovery.md#为什么要重构) 和[组件归属与运行示例](decisions/0020-components.md)。

从 [桌面入口](../apps/chat/src/desktop/main.ts) 追踪一次请求时，先看 [来源装配](../apps/chat/src/desktop/sources.ts) 选了哪些能力，再看 [Chat 任务策略](../apps/chat/src/desktop/tools.ts) 和 [Agent 可见范围](../packages/ability/src/session.ts)。提及、预检和实际操作绑定同一任务。记忆、召回和历史浏览提示按任务可见目录生成。缺少申请操作时，提示与查找都不提供申请路径，用户仍可主动选中可提及的能力。裁剪工具来源不改变用户的基础记忆设置。旧的程序式调用入口仍可用。

模型看到常用工具和按需提供的 `agent.find`。可查对象由 [Ability](../packages/ability/src/agent.ts) 按公开用途匹配。Loop 在每步开始时从当时目录取得可用工具，按资源限制缩减。Model 负责检查模型协议中的名称冲突。查找后的定义只进入后续请求，收尾不提供工具。

## 桌面 Agent 如何运行

Chat 在 [sources.ts](../apps/chat/src/desktop/sources.ts) 选择受信任来源。每组操作同时声明顺序、绑定方法和宿主开放条件。绑定时按实际工具建立可见性判断，缺少规则默认关闭。只读扩展仍经专用入口。工具目录、发现和修订预览复用同一判断。移除工具声明不会替用户关闭记忆设置。Task、研究工作区可缺省，失效的提及仍会拒绝。

应用只启动现有 Electron 入口。主进程注册 generateText、generateMessage、lookupWeb、searchImages、recognizeOcr、transcribeAudio、synthesizeSpeech、inspectImage、runLoop 和 buildContext。Flash 与 Pro 共用同一套来源装配、工具注册表与 Loop；联网检索与抓取通过独立 `POST /v1/tools/search` 与 `POST /v1/tools/fetch` 服务承接（不经过额外 Flash 搜索推理），声明式 `chat.imageSearch` 来源仅在无本地文件的联网任务按需开放 `web.image_search`（以文搜图，拦截私人信息与图片数据 URL）；以图搜图、OCR、语音识别（ASR）与语音朗读（TTS）均走宿主侧显式操作入口（[media-services.ts](../apps/chat/src/desktop/media-services.ts)），强制外发确认、不暴露给 Agent 工具目录：仅外发用户勾选的单张图片/已隔离单页图片、明确选择或本次主动录制的音频、或由宿主通过 [speech-text.ts](../apps/chat/src/desktop/speech-text.ts)（复用与 [answers.tsx](../apps/chat/ui/answers.tsx) 一致的 `remark-parse` / `remark-gfm` / `remark-math` / `remark-rehype` 语法树）单次提取的可见回答正文（自然剔除 HTML 注释/原始 HTML、跨行引用定义、未使用脚注与链接目标，避免前后端二次清理破坏可见代码正文，不含思考与工具协议）；OCR 逐页检查 `finish_reason`、空结果与缺页，截断/不完整页绝不替换原图并支持多页部分成功；麦克风权限仅在用户主动点击录制期间由主进程短暂放行纯音频采集，前端按单次录音会话对象与放行归属标识隔离等待授权、取消、关闭面板、切换会话、连续重录与组件卸载，迟到成功或失败仅清理自身资源，绝不干扰后续录音，桌面 CSP 仅放行本地 `media-src blob:` 播放合成音频。若所选主模型不支持原生图片输入，宿主通过声明式 `chat.vision` 来源按授权提供 `vision.inspect`，仅凭宿主校验后的图片引用（`img1` 等）调用有边界的 `inspectImage`（DeepSeek Flash），不传历史对话或本机路径，停止与撤权后拦截迟到结果并将用量与辅助服务标记并入任务记录。Chat 在每次请求时创建独立工具目录，宿主绑定当前会话、设置和联网授权。前端通过 ask、control、stop 等受限桥接操作参与运行。

1. [Chat](../apps/chat/src/desktop/tools.ts) 绑定本轮权限与数据来源。[Memory 工具](../packages/memory/src/memory-tools.ts) 管理个人简介与按需记忆：`memory.update_about` 维护单一「关于你」用户简介，`memory.search` 和 `memory.read` 检索按需记忆，`memory.save`、`memory.update`、`memory.forget` 执行单条按需记忆变更。`history.list`、`history.search` 和 `history.read` 只访问其他会话可引用的问答。阅读引用只在本轮有效。
2. [Ability](../packages/ability/README.md) 在每次执行前检查参数和权限。web.search 和 web.read 通过可替换查询函数使用独立 `lookupWeb`（Search / Fetch），本次发送选择联网或明确授予深度研究后才允许联网；`web.image_search` 同样受无本地文件与联网授权约束。
3. [Loop](../packages/loop/README.md) 经 Hacore 调用模型，将同一运行上下文交给工具目录执行获准操作。每步由 Chat 重新构建上下文，将工具描述和完整调用、结果序列计入必要预算。只传回工具结果的公开数据。工具请求前的临时输出会清除，最终回答仍占单个位置。
4. 本地回答元数据保存执行摘要、相关记忆标识、历史引用和网页来源。原始工具参数和工具响应不会单独写入时间线。退出时取消，启动不会恢复执行。

### 连续追问与运行中修订

[统一查询](../packages/memory/src/recall-tools.ts)在过滤后合并记忆、本会话早期问答和其他会话的历史，并在停止/截断/中断后允许按需读取本会话最近可见未完成草稿（`unfinished`，不含已删或失效资料，不恢复旧权限）；凡经自然续写或统一检索读取文件派生的未完成记录，均向后续回答传承 `localOnly` 会话隔离标记，防止被其他会话的历史检索命中。引用绑定本次运行，读取复查来源。当前会话以可用的时间线前缀为界，禁止越过编辑位置。固定决定、长句摘录和上轮有效计划由 Chat 提交给 Context。应用优先级与用户原话标记保留在桌面层。

[附件](../apps/chat/src/desktop/attachments.ts)按原消息、可选修订标识（`revision`）和片段索引回查，合并计算首轮、修订与已复用材料的累计容量（最多 16 片段 / 4 图 / 12,000 字）。自动重发只延续上一轮直接附带的文件，后续由 attachment.list 与 attachment.read 按需选取。同一任务内的会话资料复用状态由共享 `effectiveSkipFiles(user, reply)` 按「用户最后一次明确选择」判定：运行中取消「可用会话资料」（`skipFiles: true`）会立即清空已复用集合、隐藏 `attachment.*` 工具并屏蔽旧工具回执，且在同一任务连续追加、继续生成、继续任务、重试、重新生成与重开 SQLite 后持续生效（直至用户显式重新勾选），同时不永久关闭原文件在独立新一轮中的复用许可。删除附件时同时为受影响修订旧稿标记 `beforeDetached` 并保留 `localOnly`，本地仍可查看，但重建请求、重新生成、重试与跨会话检索均不再带入。获准重用的片段进入当前用户消息，回答仅存来源位置。单轮限制、双向文件↔联网互斥和删除后的排除仍生效。详见 [0011](decisions/0011-continuity.md) 与 [0018](decisions/0018-running-messages.md)。

运行中修订与首次发送共用 [validate.ts](../apps/chat/src/desktop/validate.ts) 校验，支持文字、文件片段、图片、引用与明确选中的行内 Ability 提及；文件片段在草稿装配与持久化链路中携带可选内部随机 UUID 分组标识 `Material.attachment`（严格模式限制为 UUID，绝不泄露本地路径且不发送给模型）。[Loop](../packages/loop/src/index.ts) 通过可选 `onSteps` 在每次发出工具调用后及子组完成后实时向宿主暴露含待完成调用占位回执的步骤快照，生效前宿主按候选修订后的系统提示、能力说明、实际工具目录、最小任务快照与经 `projectSteps` 投影的完整工作步骤（含等待授权与执行中调用）通过[共享预算](../apps/chat/src/budget.ts)和 `createBuilder(modules.counter)` 预检。预检按退出恢复后的目录、修订后的清单以及[正式请求的历史摘录规则](../apps/chat/src/chat.ts)校验最小内容。摘要容纳不下时，正式请求依次尝试舍弃自动复用的旧资料、压缩旧稿与清单。校验全部通过才更新权限、中断当前修订推理、取消过期确认并记录用户已看到的旧稿 `before`（结构化 `Revision` 挂载于回答记录，兼容旧 `additions`），按 4 级预算降级与首尾摘录送入下一请求。重新生成停止、失败回滚或运行中关闭重开时，通过 `mergeRolledBackRevisions` 保留原完整回答与后续历史并将本次新增追加按真实 `submitted` 状态脱权持久化到 `rolledBackRevisions`（不污染后续模型请求，再次成功重新生成亦不丢弃未处理恢复卡），界面展示资料与图片预览并通过共享 `restoreRecoveredParts` 按内部 `attachment` 分组标识严格保序还原文字、独立同名文件、同文件多片段、图片与引用（对缺少 `attachment` 的旧版记录采取保守独立保序恢复，默认仅本轮且不恢复联网/Ability/复用授权）。停止中止整轮。工具调用与结果仍成对保留。界面的请求标识负责过滤迟到通知，运行标识用于主进程的干预校验。复制走独立的纯文本 IPC，页面无剪贴板读取权限。

## 纯文本路径

命令行和未装配 Loop 的宿主可使用 generateText。桌面运行时统一走 generateMessage，即使工具列表为空也允许直接回答。

```text
apps/chat 的运行环境读取本地配置
  └─ core.register(generateText, createDeepSeek({ apiKey }))

提问 → Chat 决定历史范围和必要消息 → Context 按预算选组 → Chat 组装本轮消息 → core.run(generateText, { messages, ...options })
  → packages/model 发起请求 → DeepSeek → 返回文本与用量
  → Chat 追加成功轮次并输出回复
```

模型能力只处理当次输入。[Chat](../apps/chat/src/chat.ts) 定义上下文策略和对话行为，模型选择、请求格式与响应检查由 [DeepSeek 实现](../packages/model/src/deepseek/chat.ts) 负责。其他产品入口可以调用同一契约并自行构造消息。Hacore 只看见契约和提供方。

### 信息与上下文

[Memory](../packages/memory/README.md) 提供固定命名空间内的记录读写和查询。[桌面历史](../apps/chat/src/desktop/history.ts) 持有 SQLite 连接并同步调用 Memory 接口，使用 chat 空间和会话 ID 范围。Chat 未注册四个可选的 Memory 程序契约。Memory 从宿主给出的可见范围中检索、复核并生成候选。Chat 决定哪些消息可用。

[Context](../packages/context/README.md) 提供通用分组选择和用量报告。Chat 将已完成的问答按轮分组，当前请求必须完整保留。续写将原问题、已生成文本和续写指令一起设为必要内容。应用按所选模型独立设置应用侧估算预算与实测校准系数（Flash `32,768 / 4,096`、Pro `65,536 / 8,192`，不把服务端 1M 窗口上限直接当作应用预算，也不跨模型串用校准）。服务端返回的 KV Cache 命中与未命中统计（`cacheHitTokens` / `cacheMissTokens`）如实记入回答元数据并在上下文面板单独展示，缺失记未知、不重复计入总用量，且与本地记忆和历史授权严格隔离（绝不为追求缓存命中而扩大请求输入）。这是应用侧选择策略，服务端实际用量由模型报告。Hacore 的 RunContext 只负责能力调用。

桌面通过 [installContext](../packages/context/src/index.ts) 同时提供同步计数器和 `context.build`。追加预检、工具回执试算（[stepRoom](../apps/chat/src/budget.ts)）和正式构建共用 [Chat 预算](../apps/chat/src/budget.ts)与早期历史摘录核对，避免多轮工具回执单独放得下却在加入摘录后报 `CONTEXT_OVERFLOW`（已解决 [TD-004](../../agent/technical-debt.md#td-004-运行中追加的容量预检工具结果预估与最终请求的预算口径)）。[Context](../packages/context/src/projection.ts) 处理配对回执与压缩，Chat 负责哪些内容已失效。[Loop](../packages/loop/src/control.ts) 处理暂停、修订信号和确认等待，Chat 保留用户输入、票据及界面状态。

### 桌面记忆与身份

宿主绑定两个固定的 Memory 空间。chat 保存原始消息，personal 保存当前本机用户的个人资料、自定义指令与按需记忆。用户无需建立档案。Memory 管理记录、个人记忆、检索和工具，Context 负责选择与预算。两者均不导入产品或模型。

- [Notebook](../packages/memory/src/notebook.ts) 将「关于你」与「记忆」收敛为单一数据源架构（`schemaVersion = 4`）：`profile` 保存唯一一份完整、连贯的用户简介正文（`about`），并在内部元数据仅维护本地来源追踪（`provenance`，读取旧库时静默忽略已废弃的 `editedByUser` / `manualSegments` / `removedByUser` 字段，保持平滑兼容）；`notes` 仅保存按需查阅的具体记忆（`section: 'memory'`），分开保存精简正文（`text`）与可选本地溯源原话（`evidence`，省略时不复制整轮对话）。构造时通过单次 `SAVEPOINT` 原子幂等升级旧版（Memory 1.0 / 2.0 / 3.0）库至 `schemaVersion = 4`：旧版「关于你」资料按称呼 > 身份 > 偏好 > 其他优先无损合并进单一 `profile` 简介（不静默截断、不调用模型），同时移除旧分条 `about` 记录；原按需记录严格留在 `notes` 不扩大外发范围；冲突首选称呼优先保留并把其余降级保留在按需记忆中不丢记录。详见[决定 0024](decisions/0024-model-judgment.md)、[决定 0023](decisions/0023-about-profile.md)、[决定 0022](decisions/0022-personalization.md)与[历史决定 0007](decisions/0007-memory-usage.md)。修订号防止并发覆盖；「关于你」由用户与 AI 共同维护，开启自动了解时 AI 可以最新简介为基础自然补充、合并、重组和更新过时信息（不区分每句话由谁写入），关闭自动了解或整体清空简介需经用户确认；按需记忆保留手改记录更新确认。编辑或清空简介与删除按需记忆均收集失效来源与关联历史消息写入排除记录（含 `usedNotes` 中的 `about:profile`），并仅对共享同一失效来源消息的其他保留条目清理重叠 `evidence`，不改写原始聊天，已排除旧来源不可用于恢复旧背景，但用户后续在新消息中提供的新信息可正常记录。
- [记忆工具](../packages/memory/src/memory-tools.ts) 由主模型在 Loop 中按需调用，不增设后台模型或每轮固定整理请求，遵循“主模型负责语义理解与决策，Harness 负责权限、存储与执行保障”的边界（[决定 0024](decisions/0024-model-judgment.md)）。`memory.update_about` / `memory.save` / `memory.update` 均允许省略 `quote` 进行自然概括，输入取自当轮实际送达的用户消息（含 `submitted === true` 的运行中追加消息并关联 `source.revision`，隔离未送达草稿、旧回答、附件、`localOnly` 派生轮、网页与工具返回）。当已有非空简介因预算被截断或未进入当次实际模型请求时，宿主基于当次 `ContextReport` 的完整可见性结果明确拒绝 `memory.update_about` 覆盖（空简介仍允许创建，设置页手动编辑与清空不受影响）。`memory.search` / `memory.read` / `memory.forget` 专注按需 `memory` 记录（检索与阅读仅基于已核定事实正文与分类）。工具策略复用已有确认框：关闭自动了解、整体清空简介（`text: ""`）、修改用户手填按需记忆、含引文或代码块材料及单条遗忘均先展示具体变更并经用户确认，确认后复查版本，普通获准维护不弹窗；保留明确拒记拦截、敏感信息保护、引用版本校验与防重复。自定义指令仅用户可在设置页修改，不向模型暴露任何写工具。清空支持按 `about` / `memory` 分范围确认，不影响自定义指令或原始聊天。已提交操作不随生成失败回滚。
- [对话背景](../apps/chat/src/desktop/recall.ts) 使用 Memory 的 `aboutMemories`（别名 `baseMemories`）在开启个人记忆时仅注入一份纯文本参考材料（`关于用户\n\n...`，`id: 'about:profile'`），不再发送逐条 JSON 元数据或旧版结构化条目，位于非信任背景区且不改变系统指令或工具权限；极少数超长旧迁移简介在单轮超出 `about` 分组预算（6,800 估算单位）时按靠前核心段落适配发送而不截断本地存储，并在每次实际模型请求的 `report` 回调中同步覆盖更新 `aboutComplete`（`!aboutSelection.truncated && result.included.includes('about:profile')`，与修订预检隔离，截断时同时在指令中明确提示勿覆盖简介）。自定义指令独立注入系统提示；按需记忆不默认携带，开启个人记忆时提示有按需记忆可由 `memory.search` 查阅；统一召回区分 `已保存事实·记忆`、`当前会话原文`、`其他会话原文`。每步通过[运行时指令](../apps/chat/src/desktop/instructions.ts)（`chat-7.2.0`）按当步实际工具集组织产品与模型身份、本地时间、对话行为原则、读写与联网边界、当前目标和长期指令。不会预先检索其他会话；历史工具只在开关开启后读取允许引用的问答，关闭历史引用仍可按需检索独立保存的记忆。记忆操作与联网权限独立，联网只限当次发送。
- 命令行提供产品身份和当前模型信息，不读取桌面记忆或数据库。

### 第二阶段的桌面状态

[输入草稿](../apps/chat/ui/drafts.tsx)以会话 ID 隔离，空 ID 代表新对话；主输入框与排队卡片复用统一的[模型与思考设置控件](../apps/chat/ui/model-picker.tsx)（按 `/models` 的 `effort.supported_levels` 动态开放分档滑块，缺失时回退静态规格，不静默降级用户选择；按浮层实测高度和可用视口空间计算四边定位并在窄窗下自动限制最大高度与启用内部滚动，保证输入框零位移）。主输入框在生成期间默认直接向当前任务追加修订，主框统一模型/思考入口保持禁用并如实显示本轮固定值；显式排队创建单条独立卡片并冻结当时的文字、资料、提及、手动联网与旧文件排除规则，并在卡片上提供独立的统一模型/思考设置，同时立即释放主输入框，绑定具体 `runId` 并在出队前复验模型可用性与思考档位支持，仅在目标运行非回滚正常完成时自动发送一次，与当前草稿和运行中任务三路隔离。主进程通过 [account.ts](../apps/chat/src/desktop/account.ts) 的 `checkModel` 校验模型与思考强度组合，通过 [validate.ts](../apps/chat/src/desktop/validate.ts) 统一校验首次发送与运行中修订的资料数量、长度、提及和冲突。已发送的附件或引用保存在用户消息或回答的 `revisions` 字段中，原始片段只在所属轮次计入输入预算，记忆写入证据仍只取用户原话。用户本地搜索可以查看归档、修订片段和材料，不会自动扩大历史工具范围。

会话头元数据记录手动标题、置顶、分组和归档。导出和外链确认在主进程执行，页面不能指定本地写入路径。回答仅从本地打包资源加载代码高亮、KaTeX 样式与字体。详细取舍见[决策 0008](decisions/0008-chat-turns.md)。

### 第三阶段的上下文与文件

[应用策略](../apps/chat/src/chat.ts)协调当前问题、历史整轮、原话摘录和模型工作序列。[分组预算](../packages/context/README.md)支持非文本额外成本与校准系数。Loop 聚合整轮用量，另传末次输入量，避免将多步总计当作一次输入。增量摘录按消息 ID 和更新时间缓存，重新选择前过滤权限失效和撤回的消息。每次调用只读取当前可用来源。长工具结果可缩成摘录或失效提示，调用数组和配对关系保持不变。

[受限桥接](../apps/chat/src/desktop/main.ts)接收文件名与字节，[解析线程](../apps/chat/src/desktop/parse-local.ts)通过复用的常驻串行 `worker_threads` Worker（[parser-worker.ts](../apps/chat/src/desktop/parser-worker.ts)）返回有位置标记的片段，并在首次解析图片或 PDF 时在父进程按需固定 `@napi-rs/canvas` 原生句柄（防止 Windows 在 Worker 退出或超时终止时卸载 `skia.win32-x64-msvc.node` 引发原生访问冲突），窗口关闭时显式释放解析线程。渲染层在本地选择，提交时只传选中内容，主进程重新检查范围。模型适配器将图片编入用户消息，原始文件、未选部分及本地路径均不进入请求。文件当轮不提供联网和记忆写入。已发送的片段、上下文报告和失效状态随消息元数据持久化。详见[决策 0009](decisions/0009-context-files.md)。

### 第四阶段的执行控制

[Loop](../packages/loop/src/index.ts) 在调用组之间和模型请求前后检查暂停、取消与修订。独立的本地读取限并发，结果按请求顺序回传。记忆写入、计划变更、联网和需要确认的操作保序。工具事件通过 callId 关联具体操作，模型接收的调用数组仍保持原身份。

[运行控制](../apps/chat/src/desktop/execution.ts) 隔离不同会话和同一回答的不同运行。结构化修订作为本轮用户要求保留，并按顺序保存被中断的可见旧稿 `before`；记忆写入、联网与 Ability 授权仍由宿主按次核验（纯文本与历史提及不授权）。因修订取消的待确认请求不永久污染 Loop 的 `refused` 集合。应用启动后只恢复结果和公开记录，不恢复旧授权。界面移除常驻运行控制栏与暂停按钮（保留底层暂停能力与按需显示的 `ApprovalBar` 授权确认卡），用户在[界面](../apps/chat/ui/execution.tsx)中无需展开工具日志即可看到当前任务清单及真实进度，展开工具记录可查看按修订分段的操作详情。候选、已读和明确引用分别按实际返回、工具类型和最终回答标记计算。回答底部「更多（`···`）」通过 Portal 菜单统一提供「复制诊断信息」（优先完整 `run_trace`，过期或缺失时降级为严格脱敏摘要）。[决策 0010](decisions/0010-agent-control.md) · [决策 0017](decisions/0017-manage-task.md) · [决策 0018](decisions/0018-running-messages.md)

### 桌面对话

Chat 有终端和桌面两种入口。两者复用 [运行环境](../apps/chat/src/runtime.ts)。Electron 主进程在首次提问时初始化模型，通过 [对话管理](../apps/chat/src/desktop/conversations.ts) 选择操作位置之前的完整问答。编辑覆盖原问题，重新生成和重试复用同一回答位置，续写追加到已有文本。没有对话分支。主进程给每次请求分配一个可取消的信号，允许切换到不同会话。相同会话一次只生成一条回复。

模型实现按 SSE 事件解码，不假设一个网络包恰好是一段文本。每个文本片段经回调和受限 IPC 送入 React 页面。先原子保存问题和生成占位，再按约 250 毫秒的时间窗口写入新增后的回答，终态覆盖同一记录。替换完整回答期间临时保存原回答用于回滚，成功后移除回滚数据及失效的后续消息（并保留原回答尚未处理的 `rolledBackRevisions`）。旧 threads 表在事务内一次性迁移，重启时将遗留的生成状态恢复为中断或回滚到原回答并合并保留已落库的运行中追加内容。渲染进程不持有密钥、网络请求权限或原始 IPC 对象。Markdown 禁止执行内嵌 HTML 和远程图片。

当前应用在本机运行。推理调用 DeepSeek 的远程 API，发送选中的上下文、可用工具说明和本轮操作结果。密钥只用于请求认证，不放入消息、聊天库、草稿、日志或诊断包。桌面端通过[账户管理器](../apps/chat/src/desktop/account.ts)管理 DeepSeek 凭据，优先读取 Electron `safeStorage` 加密存储的本机密钥（不可安全加密时拒绝静默落盘明文），其次回退环境变量 `DEEPSEEK_API_KEY` 与 `.env` 且不改写外部配置；保存或删除时重建 Runtime 并原子切换：更换密钥时在途任务沿用原凭据；删除密钥时将 Conversations 与全部独立媒体服务（`mediaOps`：OCR、以图搜图、ASR、TTS）统一计入活动任务并递增 `credentialDeletionEpoch()`，删除前提示并中止所有活动任务，阻断多页 OCR 后续页继续携带旧凭据外发并拦截迟到结果；验证与余额查询（`GET /models`、`GET /user/balance`，含 `effort.supported_levels` 持久化）仅限宿主设置页调用，不注册到 Agent 工具目录。

## 谁决定用什么能力

以 [本地报告](../examples/local-report/index.ts) 为例。入口创建一个 Hacore 实例，装配摘要、详情和报告三种实现。请求只传递检查结果和是否需要详情。Hacore 调用报告实现，报告实现自行决定调用哪些依赖。

```text
应用入口                组合能力                    可替换实现
core.run(report) ───► report
                       ├─ context.run(summary) ──► 摘要
                       └─ 需要详情时
                          context.run(failures) ─► 首次加载详情模块
```

换掉摘要算法只改装配处。调整详报何时显示失败项只改报告的逻辑。只有连接、加载和调用本身的通用行为改变时才需要改 Hacore。

## 后续功能的落点

| 需要做的事 | 归属 |
| --- | --- |
| 启动本地应用、读取配置、选择实现、控制进程与权限 | `apps/<name>/` 的宿主 |
| 决定对话流程、是否调用模型、如何展示结果 | 对应产品入口或它选用的可复用流程 |
| 接入模型、文件、执行环境或其他可替换实现 | 有独立复用需求时放入 `packages/<name>/` |
| 为多个实现约定输入与输出 | 由功能所属模块导出同一契约。跨包需要时再提取共享契约包 |
| 连接契约与实现，按需加载，向组合能力传递本次调用上下文 | `packages/hacore/` |

应用依赖公开包，包不回头导入应用。新增工作区时在自身清单声明直接依赖，使用 TypeScript 项目引用表达构建顺序，并从工程根目录更新锁文件。应用测试和示例通过包名消费编译后的公共接口。

## 当前运行边界

每个 Hacore 实例有独立的内存注册表。一个顶层调用固定当时的实现映射，调用链内共享该映射。应用决定是否让多个入口共享同一实例。注册表不保存对话、任务进度或用户数据。

产品可以通过一个能力读取已有任务，通过另一个能力修改任务定义或请求执行。任务归属、授权、冲突处理由任务模块负责，内核无需了解 Chat 或 Dot。

当前只在本地应用进程中运行可信代码。应用退出后工作停止。退出后自动恢复、云端调度、用户安装扩展和不可信代码隔离均未实现。

## 执行恢复

[Model](../packages/model/src/generate-text.ts) 分类错误，[Loop](../packages/loop/src/index.ts) 通过 Hacore 执行模型请求，发出 TraceEvent 并按调用方选择恢复。[Chat](../apps/chat/src/desktop/conversations.ts) 关联上下文估算、压缩数与用户介入。[History](../apps/chat/src/desktop/history.ts) 在任务结束时写入 SQLite run_trace，通过受限 IPC 按 runId 取回。诊断失败不会撤销回答。进程突然退出可能没有终态追踪。

[工具目录](../apps/chat/src/desktop/tools.ts) 仅在允许历史引用时提供 recall.overview、history.list。范围沿用 historyCandidates。浏览时可传 since、until、role、order、session、offset、limit。省略角色和会话编号时仍为每会话最近一轮。session 是本次运行的临时编号。恢复时[重新校验来源](../packages/memory/src/recall-tools.ts)，旧调用协议不跨运行复用。

## 修订预算

[Chat](../apps/chat/src/chat.ts) 传入任务上限，[Loop](../packages/loop/src/index.ts) 根据宿主版本和取消信号独立管理总时钟与修订时钟。每步在准备上下文前重算可用工具、剩余步数和恢复模式。[执行控制器](../apps/chat/src/desktop/execution.ts) 取消 2,000 字与 8 次修订的独立硬上限，改由普通发送校验、累计资料容量、上下文试算与任务总预算共同约束，记录实际提交的修订数量，run.rounds 记录修订边界、已知用量、耗时起止与工具统计。run_trace 持久化各轮摘要，诊断不复制修订原文或附件。详见[决策 0014](decisions/0014-revision-budget.md)与[决策 0018](decisions/0018-running-messages.md)。

## 行内提及与任务授权

[0016](decisions/0016-ability.md) 将原 Tools 升级为 Ability。Hacore 继续提供程序调用契约。[发现来源](../apps/chat/src/desktop/sources.ts)读取已有定义，按可提及、可申请、可用性筛选。chat:choices 按输入的查询返回展示字段。草稿在内存中保留行内对象，发送或运行中修订时只附 ID 和位置。Conversations 校验后保存展示快照。模型得到本任务允许使用及可申请的能力说明，自行决定如何回答。

[研究资源](decisions/0015-research.md)沿用任务授权。Ability 的 taskGrants 在本次运行内维护允许和拒绝集合，新增 `grant(item)` 支持在运行中核验并授予用户明确新选中的可提及能力（保留既有拒绝记录，且不覆写已变更授权），同步更新工具目录、网址白名单与研究预算；携带文件与联网研究双向冲突在生效前拦截。tools.request 沿用 Execution 的单次票据和 approve 回调，授权在执行前复查后生效。Loop 每步获取有效上限和工具目录。Context 窗口大小保持不变，研究临时记录、网页编号与读取摘要只在任务闭包内，诊断只增加超额次数信息和研究统计。

[轻量 Task](decisions/0017-manage-task.md) 由 [Ability 的任务管理器](../packages/ability/README.md#manage--task)提供。[Chat](../apps/chat/src/desktop/tools.ts) 按本次运行绑定清单，模型通过 `task.manage` 推进步骤。重建清单沿用 Loop 累计预算，旧回答的 `plans` 经 `normalizeTasks` 只读兼容。

[Chat 预算](../apps/chat/src/budget.ts) 将当前有效清单列为必要材料。[Loop](../packages/loop/src/index.ts) 向 `projectSteps` 提供实际工具列表与本步额度，收尾和总结恢复时列表为空。Chat 折叠过期快照，[Context](../packages/context/src/projection.ts) 按宿主计数器试算并压缩工具历史，保留调用与回执配对。仍超限时，[会话降级流程](../apps/chat/src/desktop/conversations.ts) 依次释放自动复用的旧资料、缩减旧稿、改用最小清单。最小清单保留名称、步骤 ID、顺序与状态，必要内容仍放不下时显式报 `CONTEXT_OVERFLOW`。
