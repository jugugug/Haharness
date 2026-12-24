# 当前交接

更新于 2026-12-24 · [背景](context.md) · [计划](../Haharness/docs/roadmap.md) · [发布规范](delivery.md)

## 版本与下一步

- v0.0.5 收录连续对话迭代。发布状态以 [Release](https://github.com/jugugug/Haharness/releases/tag/v0.0.5) 和同名标签为准。默认分支 main 展示最新发布，后续迭代另开开发分支。
- [待办 CHAT-001](backlog.md) 跟踪隔轮图片追问。固定当前决定暂留 Chat，未来是否用于 Work 尚未决定。界面大改、分组与项目空间、模型管理、Web 深挖、工具管理和 Dream 留待确认。
- 启动只用 `npm run haharness`。参阅 [0011](../Haharness/docs/decisions/0011-continuity.md) 和[架构](../Haharness/docs/architecture.md)。先前实测授权不得跨轮沿用。

## 代码路径

- [剪贴板](../Haharness/apps/chat/src/desktop/main.ts)只提供受限写入。[页面](../Haharness/apps/chat/ui/use-chat.ts)过滤迟到的开始和增量事件。[控制器](../Haharness/apps/chat/src/desktop/execution.ts)配合 [Loop](../Haharness/packages/loop/src/index.ts)使补充立即中断旧推理，保持已执行动作、防重和总预算。任务先结束时可将未发出的补充合并到现有草稿。
- [统一检索](../Haharness/apps/chat/src/desktop/recall-tools.ts)按许可组合三类来源，同时保留专用工具。[会话资料](../Haharness/apps/chat/src/desktop/attachments.ts)只允许当前会话中已发送且开启复用的片段。未标记的旧资料不默认复用。普通追问可以重新附带上一轮资料，更早片段由模型按需读取。验证关闭权限、编辑时间线和删除场景时，检查请求体及存储。
- [会话](../Haharness/apps/chat/src/desktop/conversations.ts)保存一个可替换的决定，按原文和来源校验。上次有效计划可进入背景，修订前计划仅供回查。[运行时指令](../Haharness/apps/chat/src/desktop/instructions.ts)版本 chat-4.1.3。模型仍可能漏查、漏存或误读，不能由单一示例推断稳定性。

## 复验

见[连续对话验收](../Haharness/docs/evaluation.md#连续对话验收)。最终指令已补测，行为基线 22/22、连续对话 5/5。额外图片对照暴露了现有评分未覆盖的情况。
