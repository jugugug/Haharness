# Haharness

接手时依次读取 [协作规范](agent/agent.md)、[开发背景](agent/context.md) 和 [当前交接](agent/handoff.md)。若编码工具无法跟随链接，请按路径打开文件。先理解为什么这样做，再核对工作区。

- Git 根目录在这里。npm 工程在内层 `Haharness/`。使用 Node.js 22.16+，在工程目录运行 `npm ci` 和 `npm run check`。
- 改应用看 `Haharness/apps/`，改能力看 `Haharness/packages/`。先看对应的契约和测试，保留已有工作。
- 桌面统一用 `npm run haharness` 启动。修改桌面端还要运行 `npm run test:desktop`。桌面和命令行真实对话会发给 DeepSeek 并可能付费。不要读取、打印、提交或转发本地密钥。
- 查现状看 [README](README.md)、实现和测试。改变既有设计前查 [决策记录](Haharness/docs/decisions/README.md)，选定范围看 [开发计划](Haharness/docs/roadmap.md)。计划不代表已经实现。
- 待开发和开发中的任务看[开发待办](agent/backlog.md)，验收通过后按[任务流转与状态同步](agent/agent.md#任务流转与状态同步)移至[已完成任务](agent/completed.md)。审查或重访相关模块时按需查[技术债](agent/technical-debt.md)。准备发布看[源码发布规范](agent/delivery.md#发布-github-源码版本)。
- 复杂任务从待办条目进入[专项计划](agent/agent.md#专项计划管理)。进度只在待办维护，结项时迁移有效内容并删除计划文件。
- 独立开发任务验收通过后，按[日常 Git 协作](agent/delivery.md#日常-git-协作)在开发分支提交本次成果，交接时给出提交号。推送和发布由负责人决定。
- 新增应用或能力、修改核心时看 [开发清单](agent/development.md)。交接和发布看 [交接与发布](agent/delivery.md)。
- 新接入的编码助手优先使用这个入口。若需要专用规则文件，只引用此入口，避免复制整套规则。
