# @haharness/loop

宿主将 boundedLoop 注册给 runLoop，搭配 model.generateMessage 和每轮的工具目录使用。整个循环处于一次 Hacore 调用路径中。宿主可替换循环实现。

```ts
core.register(runLoop, boundedLoop);
const answer = await core.run(runLoop, {
  messages: [{ role: 'user', content: '查找相关记录' }],
  catalog, signal, maxCalls: 4,
});
```

- 每步重新取得可用描述，调用模型。先校验整批调用标识和目录可见性，再按依赖及权限执行。onEvent 附带 callId，单项进度按实际事件更新，模型按原始顺序收到配对结果。projectSteps 可先屏蔽失效或过长的结果，必须保留调用配对。prepare 可替换基础消息，在每步计入工具定义和本轮完整记录，循环自行追加这些记录。
- onState 观察推理、调用、等待授权和终止状态。onEvent 提供具体工具事件。onDelta 是当前一步的暂存文本，onToolStep 通知宿主移除工具请求前的临时文字。仅最终回答进入普通历史。
- 默认最多 8 步推理、12 次工具调用、180 秒。最后一次推理或达到调用额度后停止提供工具。拒绝超额批次和重复调用 ID。第二次相同写操作或第三次相同读操作会跳过执行并向模型提示调整策略。单次模型可见结果上限 8192 字节，超限反馈错误。maxTokens 是可选的累计用量阈值，按已返回的用量检查，不保证精确费用上限。
- 无自动重试。超限抛出 LoopLimit。宿主通过 AbortSignal 停止，底层模型与工具须配合取消。控制句柄只存于本地进程，不恢复中间调用。宿主可保存公开进度。

## 调度和介入

- `maxParallel` 默认为 3。只有相邻且通过 `catalog.independent` 的读取可并行。默认串行，写入、待确认和参数无效的调用不并发。指定累计 Token 阈值后逐项调度。
- `failureMode` 默认为 report，将工具失败反馈给模型。stop 遇到失败停止调度，已发出的同组读取可能已完成。
- `checkpoint(signal)` 等待宿主允许继续。推理、调用组与批准后的执行前均有检查点。`revision()` 在补充要求时递增，宿主同时更新 prepare 读取的内容。提供可选的 `revisionSignal()` 时，每步获取仅对应本次修订的信号。先更新版本与输入，再中断旧信号并为下一次请求换新。中断的推理占用一步，用量标为未知，配置 maxTokens 时按未知用量停止。没有该信号时等旧请求返回再放弃过时回复。已开始的调用保留配对，旧批次尚未开始的操作不执行。`onRequest` 提供推理步号。暂停不冻结总时限，取消会停止等待迟到的模型响应。

`LoopInput.thinking` 在一次运行中固定，逐步传给结构化模型。`onThinking` 通知宿主模型已开始返回思考信号。自定义 `projectSteps` 调整工具结果时保留原始调用数组，供实现关联本轮协议数据。

返回值中的 `promptTokens` 是末次模型调用的输入用量（若服务端提供），可与末次准备的上下文估算对照。`totalTokens` 则用于整轮汇总。
