# @haharness/loop

宿主将 boundedLoop 注册给 runLoop，搭配 model.generateMessage 和每轮的工具目录使用。整个循环处于一次 Hacore 调用路径中。宿主可替换循环实现。

可选的 `selectTools(available, remaining, calls, budget)` 返回本步保留的 ID 集合。中间两个参数包含本步可用的工具步骤数和调用次数。`selectTools` 的第四个参数、`projectSteps` 的第三个参数与 `prepare` 的第四个参数共享本步额度与收尾状态，供宿主计量提示。Loop 只取该集合与当前目录的交集，沿用目录顺序。投影、预算和整批调用校验使用同一份列表。查找后新增的工具要等下一步，收尾与总结恢复不提供工具。

```ts
core.register(runLoop, boundedLoop);
const answer = await core.run(runLoop, {
  messages: [{ role: 'user', content: '查找相关记录' }],
  catalog, signal, maxCalls: 4,
});
```

- 每步重新取得可用描述，调用模型。先校验整批调用标识和目录可见性，再按依赖及权限执行。onEvent 附带 callId，单项进度按实际事件更新，模型按原始顺序收到配对结果。projectSteps 接收当前步骤和本次实际提供的工具描述列表（收尾与总结恢复为空数组），可据此先屏蔽失效或过长的结果，必须保留调用配对。prepare 可替换基础消息，在每步计入工具定义和本轮完整记录，循环自行追加这些记录。
- onState 观察推理、调用、等待授权和终止状态。onEvent 提供具体工具事件。onSteps 可选通知宿主当前已记录及执行中的工作步骤快照（含尚未完成调用的占位回执），便于运行中修订预检与实际组装保持一致。onDelta 是当前一步的暂存文本，onToolStep 通知宿主移除工具请求前的临时文字。仅最终回答进入普通历史。
- 默认最多 8 步推理、12 次工具调用、180 秒。最后一次推理或达到调用额度后停止提供工具。拒绝超额批次和重复调用 ID。第二次相同写操作或第三次相同读操作会跳过执行并向模型提示调整策略。单次模型可见结果上限 8192 字节，超限反馈错误。maxTokens 是可选的累计用量阈值，按已返回的用量检查，不保证精确费用上限。
- 默认无自动重试。超限抛出 LoopLimit。宿主通过 AbortSignal 停止，底层模型与工具须配合取消。控制句柄只存于本地进程，不恢复中间调用。宿主可保存公开进度。

## 调度和介入

- `maxParallel` 默认为 3。只有相邻且通过 `catalog.independent` 的读取可并行。默认串行，写入、待确认和参数无效的调用不并发。指定累计 Token 阈值后逐项调度。
- `failureMode` 默认为 report，将工具失败反馈给模型。stop 遇到失败停止调度，已发出的同组读取可能已完成。
- `checkpoint(signal)` 等待宿主允许继续。推理、调用组与批准后的执行前均有检查点。`revision()` 在补充要求时递增，宿主同时更新 prepare 读取的内容。提供可选的 `revisionSignal()` 时，每步获取仅对应本次修订的信号。先更新版本与输入并换好新信号，再中断旧信号。中断的推理占用一步，用量标为未知，配置 maxTokens 时按未知用量停止。没有该信号时等旧请求返回再放弃过时回复。已开始的调用保留配对，旧批次尚未开始的操作不执行；因修订取消的待确认请求不记入永久拒绝集合。`onRequest` 提供推理步号。暂停不冻结总时限，取消会停止等待迟到的模型响应。

`LoopInput.thinking` 在一次运行中固定，逐步传给结构化模型。`onThinking` 通知宿主模型已开始返回思考信号。自定义 `projectSteps` 调整工具结果时保留原始调用数组，供实现关联本轮协议数据。

返回值中的 `promptTokens` 是末次模型调用的输入用量（若服务端提供），可与末次准备的上下文估算对照。`totalTokens` 则用于整轮汇总；`cacheHitTokens` / `cacheMissTokens` 仅在整轮每个推理步骤均收到服务端 KV Cache 统计时汇总返回（缺失或经恢复/修订中断时记未知，绝不虚报或重复计入 `totalTokens`）。

## 恢复契约

recover 默认关闭。开启后，每个修订对可恢复的模型错误最多增加一次请求。onRecovery 区分 retry 和 summary，后者关闭工具、只提交经过 projectSteps 的回执文本。prepare 第四个参数包含剩余工具推理步数、剩余调用数、连续无新增来源提示和总结标志。硬时限、取消和写入防重保持有效。配置 maxTokens 时不恢复失败请求。

onTrace 回传模型步骤和工具事件。只包含工具标识、耗时、用量（可用时）、分页数值、来源统计、错误代码等结构化数据。调用方负责保留期限和存储。异常步骤用量无法确认时不返回整轮总量。

## 可选双层预算

传入 taskLimits（steps、calls、recoveries、duration，时间用毫秒）后，maxSteps、maxCalls 和 maxDuration 按用户修订计算。整任务仍受 taskLimits 与 maxTokens 约束。onRevision 在合并补充后重建工具目录前通知宿主，onRequest 的第二个参数提供修订编号、局部步数、累计调用和可用额度。revisionSignal 应在版本改变时同步换新并中断旧信号，以便暂停或工具执行期间也能刷新局部时钟。仅提供 revision 时在检查点识别变更。不传 taskLimits 保留单预算行为。

### 执行中变更上限

在 taskLimits 基础上，宿主可提供 resources 回调返回 task 与 revision 上限。变更保留次数和时间，等待用户批准期间冻结双时钟。普通暂停仍计时。开启 recover 和 replanExcess 时，超额批次不执行，prepare 收到 excess 和剩余次数，可提示模型重排。连续超额关闭工具，保留最后回答机会。TraceEvent 用 BATCH_OVER_BUDGET 和 requested 表示被拒批次。

## 宿主复用运行控制

每次运行创建一个 `RunControl`。将 `checkpoint` 与 `revisionSignal` 交给 Loop。宿主验证运行标识、票据和输入，接受修订后先更新版本与内容，再调用 `revise()`。它会撤下旧确认、中断上次推理，保持暂停状态。`pause()`、`resume()` 与检查点配合，任务取消信号可中止等待。运行结束调用 `finish()` 释放等待。

`waitForDecision` 同时返回是否接受、是否由用户明确决定。只有宿主核验票据后才能用 `decide` 提交用户选择。取消、结束和修订不计为明确拒绝。`remainingBudget` 计算局部与累计上限共同允许的额度，`recordUsage` 将每个事件记到当前轮次一次。见[控制与记账测试](test/control.test.ts)。
