# @haharness/hacore

Hacore 把一个具名的输入输出契约连接到一个本地实现。能力可以调用其他能力，组合结果仍按相同方式注册。包没有运行时依赖。

## 定义与使用

```ts
import { createHacore, defineCapability } from '@haharness/hacore';

const count = defineCapability<string, number>('text.count');
const describe = defineCapability<string, string>('text.describe');

const core = createHacore();
core.register(count, (text) => text.length);
core.register(describe, async (text, context) => {
  const size = await context.run(count, text);
  return `长度为 ${size}`;
});

await core.run(describe, ' A '); // 长度为 3
core.replace(count, (text) => text.trim().length);
await core.run(describe, ' A '); // 长度为 1
```

在有多个文件时，把契约放在[单独的模块](../../examples/local-report/contracts.ts)中，共同导入同一个对象。标识用于诊断和检查重名，不能用重新声明同名契约的方式更改输入输出类型。类型约束在编译时生效，外部数据由接收它的实现做运行时校验。

## 接入约定

| 操作 | 行为 |
| --- | --- |
| `defineCapability<I, O>(id)` | 创建冻结的契约对象。标识非空，首尾没有空白。推荐使用 `领域.动作` |
| `createHacore()` | 创建空的宿主，各实例独立 |
| `core.register(contract, provider)` | 绑定新实现。重复注册会报错 |
| `core.replace(contract, provider)` | 换掉已有实现。只影响之后发起的顶层运行 |
| `core.has(contract)` | 检查该契约是否已注册，不执行加载器，也不保证加载一定成功 |
| `core.run(contract, input)` | 开始一次运行，始终返回 Promise |
| `context.has`、`context.run` | 在当前运行的实现映射上检查和调用依赖 |

**实现**可以直接传入同步或异步函数 `(input, context) => output`，也可以提供加载器。真正需要延后模块加载时，把动态导入放在加载器内。

```ts
core.register(failures, {
  load: async () => (await import('./failures.js')).describeFailures,
});
```

首次并发调用共享同一次加载。成功后缓存的是实现函数，每次调用独立处理输入。加载失败后下次可重试。替换会为该能力创建新的加载缓存。旧实现持有的外部资源由提供方和宿主管理。

**组合**时使用传入的 `context`。在组合中直接用外部 `core.run` 会另开一次运行，无法沿用当前的实现映射和调用路径。不要跨运行缓存上下文。映射只固定实现的选择，业务数据和外部资源仍由实现自行管理。

## 跨模块声明与发现

同一个 Capability 在宿主中对应一个当前实现。需要按类型汇集多个来源时，用独立的 `Point<T>`。旧的 `createHacore()`、`RunContext` 及调用代码保持兼容。

```ts
import { assemble, definePoint } from '@haharness/hacore';

const labels = definePoint<string>('view.labels');
const runtime = assemble([
  { id: 'one', install({ offer }) { offer(labels, 'index', '索引'); } },
  { id: 'two', install({ offer }) { offer(labels, 'notes', '笔记'); } },
]);
runtime.all(labels); // 按声明顺序返回只读的 { origin, id, value } 条目
```

来源必须由宿主显式接入。`install` 只同步调用 `register` 或 `offer`，不返回值，不读私有数据，不做外部操作。装配结束后写入口失效。查询不启动加载器。扩展点由使用方定义一次，按对象身份匹配，重名异契约及同一扩展点内的重复 ID 被拒绝。可传入纯函数 `definePoint(id, capture)` 在装配时复制可变字段。默认按引用保存值，冻结条目不冻结闭包。仅安装可信来源。

在发布前构建并检查整组来源。每次任务固定一份 runtime，同时使用它的 `all` 和只读 `core.has/run`。切换时只替换宿主引用。已有运行继续使用旧实例，权限变化须在执行前复查，外部资源由宿主管理。未使用声明的程序仍可直接通过旧入口独立替换实现。见 [0019](../../docs/decisions/0019-discovery.md)。

## 错误处理

注册和替换的错误同步抛出。执行错误通过 Promise 拒绝传播。内核错误可用 `instanceof HacoreError` 识别，`path` 按调用顺序给出能力标识。

| `code` | 对应情况 |
| --- | --- |
| `ALREADY_REGISTERED` | 重复注册同一个契约 |
| `NOT_REGISTERED` | 尝试运行或替换未注册的能力 |
| `CONTRACT_MISMATCH` | 同一标识对应不同契约对象 |
| `CIRCULAR_CALL` | 同一调用分支回到祖先能力。允许顺序多次调用与并行分支复用 |
| `LOAD_FAILED` | 加载器失败或未返回函数，原始错误保存在 `cause` |

实现函数本身抛出的错误原样传播。非法标识或无效的提供方参数抛出 `TypeError`。
