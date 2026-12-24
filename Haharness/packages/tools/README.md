# @haharness/tools

在宿主进程内定义、组合并执行 Agent 可见的操作。每轮由宿主装配一个目录，无全局注册表或常驻进程。底层能力仍通过 Hacore 提供。

```ts
import { createHacore } from '@haharness/hacore';
import { defineTool, toolset, createCatalog } from '@haharness/tools';

const count = defineTool({
  id: 'text.count', title: '字数', description: '统计 Unicode 码点数',
  effects: { network: false, writes: false },
  fields: { text: { type: 'string', maxLength: 2000 } },
  execute({ text }) { return { data: [...text].length, summary: '已计数' }; },
});
const catalog = createCatalog(toolset(count), tool => !tool.effects.writes);
await catalog.execute(count.id, { text: '你好' }, {
  core: createHacore(), signal: new AbortController().signal,
});
```

- `defineTool` 用同一份扁平字段定义推导输入、生成 JSON Schema 并在调用时校验。目前支持非空字符串和范围整数，字段可声明 optional 和 description，拒绝额外参数。只装配可信实现，字段声明无法隔离第三方代码。
- `toolset` 合并工具和集合，拒绝重复 ID。按 `领域.动作` 命名，`catalog.list(group?)` 返回描述，`get` 和 `has` 查询当前可见项。
- 策略先判断初始可见范围，执行时携带校验过的参数再检查。可返回 allow、ask、deny，或布尔值。ask 由宿主提供 approve 回调，缺省拒绝，批准后复查。不要把工具特征当作授权证明。
- `execute` 返回 success、invalid、denied、unavailable 或 failed。可观察 requested、approval、started、completed、failed 和 cancelled 事件。默认 65 秒超时，外部取消向上传播。实现应响应 signal 并自行释放资源，超时停止等待不能撤销外部行为。
- data 应可序列化为 JSON，summary 和 sources 供本地展示。组合能力调用传入的 core.run。ToolError 仅用于可以公开的错误信息。webTools 按轮创建，接收可替换的查询函数，使用 nextOffset 翻页时复用本次摘要，网址范围及是否允许联网由宿主控制。

`effects.independent` 用于显式声明可独立执行的读取，默认不并发。`catalog.independent(id, args)` 校验写入标记、当前可见性、参数和实际授权。策略应只作判断，不在检查时产生副作用。调用时再次验证。等待批准后，宿主提供的 `beforeStart` 可阻止已暂停、改变或取消的操作继续。
