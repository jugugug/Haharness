# @haharness/context

`context.build` 根据输入预算选择有序文本组。使用者负责提供内容、组内关系和优先级，并把选中组映射到目标格式。没有存储、模型、产品或网络依赖。

```ts
import { createHacore } from '@haharness/hacore';
import { buildContext, createBuilder } from '@haharness/context';

const core = createHacore();
core.register(buildContext, createBuilder());
const report = await core.run(buildContext, {
  capacity: 8192, reserve: 1024,
  sections: [
    { id: 'notes', parts: ['观察结果', '相关材料'], priority: 5 },
    { id: 'goal', parts: ['完成报告'], required: true },
  ],
});
```

可用输入预算 available 等于 capacity 减去 reserve。先保留 required 组，再按 priority 降序选择整组，同级优先靠后的组。可选组放不下时跳过，继续检查其余分组。included 和 omitted 均按原顺序列出 ID。重复 ID、非法预算或非法计数会抛错。必要内容超出预算时抛出 ContextOverflow。

分组可标记 group，并通过输入的 limits 指定各组总预算。报告 groups 返回各组已采用的用量。超出组预算时，同样按优先顺序整段取舍。调用方可指定 dedupeKey，已选中的相同键会排除重复的可选组，必要组不静默丢弃。来源由调用方用 included 中的 ID 回查。

used 表示选中组的总计量。默认每段按 UTF-8 字节数加 8 估算，estimated 为 true。宿主可传入 `createBuilder({ estimated, count })` 提供适用的计数器，count 接收完整分组，应计入目标格式的额外开销。估算不能保证服务端接受请求，实际推理用量由模型返回。

调用方可传入正数 `factor` 校准文本计数，默认 1。每组先将计数乘以系数并向上取整，再加上可选的非负整数 `extra`（例如图片的估算用量）。两项都参与容量和分组上限检查。应用持有历史、来源、估算策略和实际用量，Context 本身不访问聊天库或模型。

## 预检与压缩

使用 `assemble` 的宿主可以在同一个来源中调用 `installContext(api, counter)`。该函数注册 `buildContext`，并向目录提供与该实现配套的同步计数器。用 `createBuilder(contextCounter(runtime))(input)` 预检，再用 `runtime.core.run(buildContext, input)` 正式构建。计数器应是稳定、无副作用的函数。旧式单独注册不会发布计数器，目录缺项时预检使用默认字节估算。

`sectionCost` 计算单组成本。`calibrate` 根据已知输入用量校准系数。`excerptText` 保留原文首尾。`projectResults` 接收配对的调用和回执，按整组移除早期记录，逆序对剩余回执应用宿主提供的失效策略，再按字节预算摘录或省略。`fixed` 可保留宿主给出的替换文本。宿主还可传入纯函数 `fits(candidate)` 直接计量投影后的消息。首次试算能放下就保留，超出时从最早一组缩减并复查。`maxBytes`、`resultLimit` 与 `windowBytes` 只接收字节数。最近一组和必要回执可能超出软预算，仍须对整个请求执行最终构建。见[边界测试](test/projection.test.ts)。
