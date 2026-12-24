# @haharness/memory

宿主使用 `sqliteMemory(db, space)` 将一个 SQLite 连接绑定到固定命名空间。连接由宿主创建和关闭。无需模型，既可以同步调用，也可以通过 `registerMemory` 把同一实例注册到 Hacore。每个注册表只绑定一个实例，产品按需要划分命名空间，调用方不能通过查询参数切换空间。

```ts
import { DatabaseSync } from 'node:sqlite';
import { createHacore } from '@haharness/hacore';
import { sqliteMemory, registerMemory, changeMemory, queryMemory } from '@haharness/memory';

const db = new DatabaseSync(':memory:');
const core = createHacore();
registerMemory(core, sqliteMemory(db, 'projects'));
const key = { scope: 'demo', id: 'one' };
await core.run(changeMemory, [
  { put: { ...key, kind: 'note', source: 'manual', text: '离线验收' } },
]);
const notes = await core.run(queryMemory, { scope: 'demo', keyword: '验收' });
await core.run(changeMemory, [{ remove: key }]);
db.close();
```

- `memory.change` 批量处理按 scope 和 id 标识的记录。put 整条写入或替换，保留创建时间。at 可传毫秒时间戳。remove 只删除指定记录。关联规则由调用方决定，相关变更可放在同一批次，任一写入失败时整批回滚。
- `memory.query` 在绑定空间内按插入顺序返回结果。scope、id、source、kind 精确匹配。since 和 until 按更新时间筛选，包含端点。keyword 为字面子串，ASCII 忽略大小写。省略 scope 可查该空间所有范围。
- `memory.search` 和 `memory.recall` 分别对应 searchMemory 和 recallMemory。输入 text、可选的 filter、excludeScopes 和 limit。先在绑定空间内过滤，再分词、匹配、按相关程度和时间排序。空文本按最近更新时间返回，召回模式附加中文子串匹配和正文去重。返回 record、score、matched。
- 需要先按业务逻辑合并记录时，宿主可将带 id、scope、text、updated 和可选 title 的候选项交给 `rankRecords`。它只处理传入的数据，默认使用召回模式，不决定哪些来源允许读取。当前实现为本地文本检索，未使用向量模型。
- metadata 使用 JSON 对象，时间按毫秒保存。宿主负责控制权限、数据保留和本地文件保护，逻辑范围不提供加密。
