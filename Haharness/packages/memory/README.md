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

[Notebook](src/notebook.ts) 将个人资料统一划分为两个分区：`about`（「关于你」，开启个人记忆后随对话默认提供）与 `memory`（「记忆」，全部按需查阅），按事实条目增量维护并分开保存精简正文（`text`）与仅作本地溯源的用户原话依据（`evidence`）。构造时通过单次原子批次（`SAVEPOINT`）幂等升级旧版（Memory 1.0 / 2.0）记录至 `schemaVersion = 3`：旧基础资料统一纳入 `about`，旧按需记录（含手动改为按需的称呼）严格留在 `memory` 不扩大外发范围；冲突首选称呼按用户手改优先与最新时间保留唯一条目，其余降级保留在 `memory` 不丢记录；超长旧基础资料不静默截断，默认背景由 `aboutMemories` / `selectAboutMemories` 按优先级（首选称呼优先）在容量内选取。宿主传入个人空间与同步的关联来源查询，排除标识同时覆盖正文与原话依据并与记忆变更同批提交；删除或改写记录时同步原子清理其他保留条目中重叠包含旧内容或同失效消息的 `evidence`（保留其正文与来源）。助手新建记录时存储层同样禁止 `project` / `other` 写入 `about`。历史开关与长期指令沿用既有设置格式，不因关闭个人记忆或清空记忆而失效。

每个任务调用一次 `memoryTools(book, task)`，注入本轮用户原话、来源、引用表和变更回调。组件在列举与执行时检查个人记忆开关、修订号与用户手改优先规则。检索与阅读仅基于已核定事实正文与分类，不索引或向模型外发 `evidence`。原文解析先在完整非代码块文本上识别配对与跨句引文区间、再在引文外切句，确保工具可见性、拒记检测与写入授权使用一致边界，拦截翻译/台词引文材料并区分用户陈述中引号标出的短名称；原话中任一引文外子句表达拒绝保存记忆时，即使绕过工具筛选也无法新增或更新；`memory.update` 在自动了解开启与关闭下均分离核验目标对象与具体事实槽位及同类多条唯一性，任一不符或目标不清时保守拒绝；写入前将 `quote` 还原至完整分句语境执行双向否定极性与他人主语校验。宿主叠加后续追加、附件等写入限制，删除用工具目录的确认流程调用 `approveDeletion`，确认后复查同一修订和目标。见[无 Chat 的调用示例](test/personal.test.ts)。`aboutMemories`（别名 `baseMemories`）提供默认背景候选，`memoryInstructions` 生成使用说明。渲染端可从 `@haharness/memory/profile` 导入纯数据契约、容量选择与说明。

## 统一召回

[recallTools](src/recall-tools.ts) 通过 `RecallSources` 读取当前范围、可选历史和个人记忆。来源方按当前授权提供过滤后的记录与统计，不能直接传入未过滤的原始库。搜索、阅读和恢复分别复查来源。阅读还核对签发时的版本和文本。禁用历史时不调用历史与概览回调。仅限当前范围的结果通过 `onLocalOnly` 通知宿主。概览可单独装配以沿用原有顺序与可见性。提供召回搜索与阅读时可调用 `recallInstructions(state, { overview, browse })`，按实际开放范围传入概览可用性和宿主的浏览说明。
