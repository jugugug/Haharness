# @haharness/memory

宿主使用 `sqliteMemory(db, space)` 创建绑定到固定命名空间的 Memory 实例，负责创建和关闭 SQLite 连接。调用方不能通过查询参数切换空间。读写和检索都无需模型。

## 直接调用与可选的 Hacore 接入

持有 Memory 实例的程序可以同步调用 `query` 和 `change`。桌面 Chat 通过这种方式管理 [会话记录](../../apps/chat/src/desktop/history.ts)（`chat` 空间）和[个人资料与设置](src/notebook.ts)（`personal` 空间）。

Memory 还为程序提供四个可通过 Hacore 调用的 Capability，分别是 `memory.query`、`memory.change`、`memory.search` 和 `memory.recall`。产品决定是否注册，Hacore 按契约调用对应的实现。

**当前 Chat 没有注册这四项。** 包内测试覆盖了[读写](test/memory.test.ts)和[检索](test/recall.test.ts)。保留这些契约供未来按需复用。如果其他组件需要通过 Hacore 组合调用或替换记忆实现，再评估接入。

## 与 Agent 工具的区别

Agent 使用的[记忆工具](src/memory-tools.ts)由 Memory 定义，宿主按任务授权并提供确认入口。注册 Capability 不会自动向 Agent 开放工具。以同名的 `memory.search` 为例，Capability 在绑定空间内检索，向程序返回完整记录和匹配信息。个人记忆工具只对本轮允许访问的个人记忆调用 `rankRecords`，向 Agent 返回摘录和本轮有效的引用，不调用同名 Capability。

## 通过 Hacore 调用的示例

`registerMemory` 将四个契约绑定到同一个 Memory 实例。每个 Hacore 注册表只能用这组契约绑定一个实例。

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

## 读写与检索规则

- `memory.change` 批量处理按 scope 和 id 标识的记录。put 整条写入或替换，保留创建时间。at 可传毫秒时间戳。remove 只删除指定记录。关联规则由调用方决定，相关变更可放在同一批次，任一写入失败时整批回滚。
- `memory.query` 在绑定空间内按插入顺序返回结果。scope、id、source、kind 精确匹配。since 和 until 按更新时间筛选，包含端点。keyword 为字面子串，ASCII 忽略大小写。省略 scope 可查该空间所有范围。
- `memory.search` 和 `memory.recall` 分别对应 searchMemory 和 recallMemory。输入 text、可选的 filter、excludeScopes 和 limit。先在绑定空间内过滤，再分词、匹配、按相关程度和时间排序。空文本按最近更新时间返回，召回模式附加中文子串匹配和正文去重。返回 record、score、matched。
- 需要先按业务逻辑合并记录时，宿主可将带 id、scope、text、updated 和可选 title 的候选项交给 `rankRecords`。它只处理传入的数据，默认使用召回模式，不决定哪些来源允许读取。当前实现为本地文本检索，未使用向量模型。
- metadata 使用 JSON 对象，时间按毫秒保存。宿主负责控制权限、数据保留和本地文件保护，逻辑范围不提供加密。

## 个人记忆

[Notebook](src/notebook.ts) 将个人资料与按需记忆收敛为单一数据源架构（`schemaVersion = 4`）：`profile` 保存唯一一份完整连贯的「关于你」用户简介（`about`），并在内部元数据保留本地来源追踪（`provenance`）、用户手动改写锚点（`manualSegments`）与用户已移除项（`removedByUser`）；`notes` 仅保存按需查阅的具体记忆（`section: 'memory'`），分开保存精简正文（`text`）与仅作本地溯源的用户原话依据（`evidence`）。构造时通过单次原子批次（`SAVEPOINT`）幂等升级旧版（Memory 1.0 / 2.0 / 3.0）记录至 `schemaVersion = 4`：旧版「关于你」资料按称呼 > 身份 > 偏好 > 其他优先无损合并进 `profile` 且不静默截断，同时移除旧分条 `about` 记录；原按需记录（含手动改为按需的称呼）严格留在 `notes` 不扩大外发范围；冲突首选称呼优先保留用户手改或较新条目并将旧冲突条目保留在按需记忆中不丢记录。宿主传入个人空间与同步的关联来源查询，编辑/清空简介或删除/改写按需记忆时同步排除失效来源与关联历史消息（含 `usedNotes` 中的 `about:profile`），并仅对共享同一失效来源消息的其他保留条目清理重叠 `evidence`。`updateAbout` 支持 AI 持续整合、去重、更新或重组简介：保护用户手动编辑过的内容不被自动了解覆盖或删去、拦截无当轮依据复活用户已移除的旧内容，同时不永久锁定整份简介（允许在保留用户手改的前提下继续补充新信息）；明确更正或移除时允许调整对应部分。历史开关与长期指令沿用既有设置格式，不因关闭个人记忆或清空简介/记忆而失效。

每个任务调用一次 `memoryTools(book, task)`，注入本轮用户原话、来源、引用表、当次简介完整可见性判定（可选 `aboutComplete`）和变更回调。组件负责权限、数据管理与执行保障，将自然语言语义决策交由主模型与运行时指令配合完成：新增 `memory.update_about` 维护「关于你」简介（允许复用已有受信任背景，新增/变更事实须附当轮连续原话 `quote` 并通过数字/英文标识与内容锚点校验；当已有非空简介未完整进入当次实际模型请求即 `aboutComplete() === false` 时拒绝覆盖以防丢失未展示原内容，空简介仍允许正常创建），`memory.search` / `memory.read` / `memory.save` / `memory.update` / `memory.forget` 专注按需 `memory` 记录（检索与阅读仅基于已核定事实正文与分类，不索引或外发 `evidence`）。原文解析先在完整非代码块文本上识别配对引文区间再在引文外切句，统一驱动工具可见性、拒记检测与明确授权判断：屏蔽引文段落/命令与代码块内部的自行授权，向右授权至句末支持一次明确保存多项事实；保留敏感信息限制、引用版本校验、手改保护与单条删除确认流程 `approveDeletion`。见[无 Chat 的调用示例](test/personal.test.ts)。`aboutMemories`（别名 `baseMemories`）在开启个人记忆时仅返回单份纯文本参考材料（`关于用户\n\n...`，超预算旧迁移简介按靠前段落适配而不截断存储），`memoryInstructions` 生成使用说明（传入 `aboutTruncated = true` 时补充提醒勿覆盖截断简介）。渲染端可从 `@haharness/memory/profile` 导入纯数据契约与说明。

## 统一召回

[recallTools](src/recall-tools.ts) 通过 `RecallSources` 读取当前范围、可选历史和个人记忆。来源方按当前授权提供过滤后的记录与统计，不能直接传入未过滤的原始库。搜索、阅读和恢复分别复查来源。阅读还核对签发时的版本和文本。禁用历史时不调用历史与概览回调。仅限当前范围的结果通过 `onLocalOnly` 通知宿主。概览可单独装配以沿用原有顺序与可见性。提供召回搜索与阅读时可调用 `recallInstructions(state, { overview, browse })`，按实际开放范围传入概览可用性和宿主的浏览说明。
