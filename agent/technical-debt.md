# 技术债

[协作规范](agent.md) · [开发待办](backlog.md) · [已确认计划](../Haharness/docs/roadmap.md)

这里保留以后可能用得上的工程证据，让负责人能集中判断当前交付。入册不代表排期、授权改动或阻塞验收。只在审查或重访相关模块时按需查看。

## 如何维护

- 只记有具体影响或复查线索的发现。用稳定编号 `TD-NNN`，写清归属、观察依据、暂缓原因和重看条件。区分已复现的小缺陷、测试缺口与推测的风险。纯风格偏好可略过。
- 同一问题补充原条目。实际影响扩大、违反明确验收约定或出现数据与安全风险时，及时报告，需跟进的把正文移到[开发待办](backlog.md)，原编号留链接。是否排期由负责人决定。
- 已解决或已失效时，在原编号下简记结论和验证依据。无需每轮重新列出存量技术债。

## TD-001 Task 防重的等价操作

**已复现的小缺陷 · Ability / Manage**　[任务管理器](../Haharness/packages/ability/src/manage/task.ts)按参数签名和版本识别重复操作。给「核对安排」追加「确认地点」，把标题设回原值，再重复追加，会得到两个同名步骤。连续提交 `确认地点` 和 `确认地点|` 也能产生相同结果。

完全相同的连续追加已能拦截。若日常任务出现重复步骤或调整防重逻辑，再核对解析后的参数和更新前后的实际状态。保留真实改动后有意添加同名步骤的能力。

## TD-002 溢出测试未覆盖建单后的边界

**测试缺口 · Chat / Context**　[离线用例](../Haharness/apps/chat/test/task.test.ts)使用 8000 个「字」，首次模型请求前就已溢出，无法验证已创建的清单放不下时的处理。独立离线复测中，6080 字样例保留了紧凑清单，6090 字样例建单后显式报 `CONTEXT_OVERFLOW`。实现符合预期，字数仅是当时样例。

下次调整最小清单或必要材料预算时，可让测试先确认建单成功，再分别验证紧凑清单的步骤状态和确实容纳不下时的错误。

## TD-003 Task 实测断言的证明范围

**测试改进 · Chat / 行为评估**　[实测脚本](../Haharness/apps/chat/test/task-live.mjs)中，两个快照可能只是建单和结项，清单标题存在也无法证明进度正确。其他工具有调用记录不能证明读取成功。长链场景记录了压缩次数，仍需结合轨迹判断是否触发压缩。

现有轨迹可供人工核验。若以后依赖自动判分验收这些行为，再按场景核对中间进度、请求中的步骤状态、读取结果及实际压缩情况。允许合理合并步骤。

## TD-004 运行中追加的容量预检、工具结果预估与最终请求的预算口径

**维护风险 · Chat / Loop / Context · 已部分消除，剩余暂缓**　[CORE-008](completed.md#core-008-上下文与执行预算) 已合并容量、输出预留、分组和步骤提示。桌面通过 [installContext](../Haharness/packages/context/src/index.ts) 复用同一估算器。[追加预检](../Haharness/apps/chat/src/desktop/conversations.ts)与[正式请求](../Haharness/apps/chat/src/chat.ts)共用 [Chat 预算](../Haharness/apps/chat/src/budget.ts)和 [Loop 剩余额度](../Haharness/packages/loop/src/index.ts)。

**剩余边界**　工具仍在执行时只有占位回执，预检也无法预知真实模型用量。旧宿主若绕过 `installContext` 只注册自定义构建器，或仅提供调用视图，同步预检仍使用默认字节计数。预检不得执行工具、变更授权或中断原任务。正式请求仍须检查是否溢出。

**重评条件**　有新增计数器或宿主时验证其是否走同一装配入口。若复现误拒、受理后溢出或关键结果被错误省略，按实际缺陷转待办。保留[运行中修订回归](../Haharness/apps/chat/test/running-revisions.test.ts)、[自定义计数器集成测试](../Haharness/apps/chat/test/discovery.test.ts)和[临界值测试](../Haharness/packages/context/test/projection.test.ts)。既有 [CHAT-004](completed.md#chat-004-收尾时省略刚读取的原文) 和 [CHAT-014](completed.md#chat-014-新增研究能力时容量预检漏算) 继续按原标准回归。
