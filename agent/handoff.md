# 当前交接

更新于 2026-12-24 · [背景](context.md) · [开发计划](../Haharness/docs/roadmap.md) · [交接规范](delivery.md)

## 交接点

[第四阶段](../Haharness/docs/roadmap.md#loop-20)已完成本地开发。工程目录仍只用 `npm run haharness` 启动，各能力随应用装配。新检出缺少依赖时按[安装说明](delivery.md)运行 `npm ci`。真实模型调用需要单独确认授权。

本页对应 v0.0.4 源码快照。具体发布状态以 [GitHub 发布记录](https://github.com/jugugug/Haharness/releases) 和标签为准。

## 接手时要知道什么

- [决策 0008](../Haharness/docs/decisions/0008-chat-turns.md)记录为什么分开草稿、用户明确排队的下一条、执行中请求、持久化会话与工具协议数据。启动入口、单时间线和历史授权方式不变。
- [输入区](../Haharness/apps/chat/ui/conversation.tsx)和[草稿](../Haharness/apps/chat/ui/drafts.tsx)支持按会话恢复文字、引用、回取、单条排队与附件预览。输入框准备下一条时，停止或失败都不自动发送。未发送附件和原始文件选择不跨重启。
- [消息呈现](../Haharness/apps/chat/ui/answers.tsx)支持高亮复制、数学公式、折叠与目录。[会话管理](../Haharness/apps/chat/src/desktop/conversations.ts)保留置顶、分组、归档和手动标题，当前会话可导出 Markdown。侧栏全文搜索不需要模型历史权限。
- 深度思考按轮开启，默认关闭。工具链保留原始调用数组供[适配器](../Haharness/packages/model/src/deepseek.ts)关联临时协议片段，避免将其复制到用户消息、日志或导出。编辑、重新生成、重试和续写继承原设置。联网仍单次授权。
- [第一阶段决策](../Haharness/docs/decisions/0007-memory-usage.md)继续生效。附件与引用只作参考，不直接授权工具，也不作为保存记忆时的用户原话。[行为评估](../Haharness/docs/evaluation.md)仍随日常离线检查运行。
- [决策 0009](../Haharness/docs/decisions/0009-context-files.md)解释为什么要先算必要预算，为什么在本地摘录而不额外请求模型，以及为什么不能只删除文件字段。[应用选择策略](../Haharness/apps/chat/src/chat.ts)依赖工具配对完整和原消息定位。修复过一处二次分配挤掉早期短决定的问题，保留[小预算回归](../Haharness/apps/chat/test/documents.test.mjs)。
- [解析入口](../Haharness/apps/chat/src/desktop/parse-local.ts)接收字节，内部线程处理。附件当轮禁用联网和记忆写入，仅选择的内容随问题保存，按钮列出的是当轮资料。追问不自动重发附件，带文件的回答和派生回答不可被其他会话检索。删除片段后保留原对话可读，受影响的旧轮不再回放。具体范围见[使用说明](../README.md#文件与来源)。

- [决策 0010](../Haharness/docs/decisions/0010-agent-control.md)记录了第四阶段执行、授权和来源边界。任务修订与下一条草稿分离。计划由模型主动提交，用户补充只影响后续行动，暂停不会冻结已发出的请求或总时限。删除单条记忆需确认。关停不恢复执行。
- [前端](../Haharness/apps/chat/ui/execution.tsx)按真实工具事件展示计划、执行结果和来源。以[调度器](../Haharness/packages/loop/src/index.ts)和[会话控制](../Haharness/apps/chat/src/desktop/execution.ts)为准。保持调用 ID 和供思考协议使用的数组身份。工具展示字段不得直接透传原始参数或私密推理。

## 本轮验证

- `npm run check` 通过，110 项离线测试与本地示例。包含逆序并发、写入后超时、拒绝过期确认、停止后的迟到响应和补充后跳过旧操作。
- `npm run test:desktop` 通过。临时 Electron 目录使用模拟网络，验证四阶段交互、深浅外观与窄窗口、暂停和补充、独立草稿、来源跳转、拒绝和允许、重启后恢复记录。截图在工程 build 目录，不提交。
- [行为与专项复验](../Haharness/docs/evaluation.md#第四阶段的复现入口)使用 DeepSeek Flash、虚构输入、临时数据库和模拟网页。验证已保存称呼、思考链上的工具回传、附件位置、长对话编辑、五条检索两条阅读一条明确引用、删除确认与中途调整。发现过模型反复更新计划、协议误入正文、Word 段号过宽与删除后的矛盾，已修复并做针对性复测。未测试真实历史库与真实网页质量。300 次付费授权仅限本轮。
- 前四阶段均在本地工作区，不含发布或推送。

## 接下来

负责人已确认发布后的优先级。P0 修复桌面复制和任务修订，P1 补齐附件追问、统一检索和本会话回查，P2 改进长期决定与工作状态。分组和整体 UI 专项另议。优先记录实际会话中计划过多、漏标来源、复杂版式和长对话隐含决定遗漏等可复现问题。模型管理、Web 深挖、工具管理与 Dream 继续遵循[暂缓范围](../Haharness/docs/roadmap.md#暂缓范围)。
