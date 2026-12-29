<div align="center">
  <img src="Haharness/apps/chat/assets/haharness.png" width="80" alt="Haharness 小驹图标">
  <h1>Haharness</h1>
  <p><strong>让 Agent 接得上前面的工作，也让你随时接得过来。</strong></p>
  <p><a href="https://github.com/jugugug/Haharness/releases/latest">最新源码版 v0.1.0</a> · <a href="#快速开始">快速开始</a> · <a href="#版本演进">版本演进</a> · <a href="Haharness/docs/usage.md">使用指南</a> · <a href="AGENTS.md">开发指南</a></p>
</div>

Haharness 是一个用 TypeScript 构建的开源 Agent 运行框架。它的第一个应用是桌面 **Chat**，目前支持 DeepSeek Flash 和 Pro。

我们希望 AI 能在一次次对话中逐渐了解你，记住重要的事情，理解不断变化的需求。你可以和它深入讨论一个想法，也可以交给它一项任务，随时补充要求、改变方向或接手工作。

## v0.1.0 · Chat

| 你想做的事 | 在 Chat 里 |
| --- | --- |
| 深入讨论 | 从日常闲聊到推敲方案，按需选择模型和思考强度。聊得久了，助手可以回查前面讨论过的选项和条件。 |
| 让助手逐渐了解你 | 开启自动了解后，你和 AI 共同维护「关于你」。具体资料按需查阅，回复方式由你在自定义指令里设定。 |
| 中途改变方向 | 回答还没写完时，直接补充要求、发送文件或纠正方向，无需等到下一轮。 |
| 结合资料思考 | 发来一张图片或一份文档，同时开启联网，让助手结合公开资料核查，再从回答下方查看来源。 |
| 专注于对话 | 工具在后台运行。需要授权时由你决定，执行中也可以随时停止。 |

[本版变化与升级说明](CHANGELOG.md#v010)

## 快速开始

这是**源码版**，优先在 Windows 上验证。准备 Git、Node.js 22.16+ 和自己的 DeepSeek API Key。

```sh
git clone https://github.com/jugugug/Haharness.git
cd Haharness/Haharness
npm ci
npm run haharness
```

打开左下角 **设置 → 模型**，填写 API Key，选择「验证并保存」。也可使用环境变量或 [`.env`](Haharness/.env.example)，本机保存的密钥优先。

以后在内层 `Haharness/` 运行 `npm run haharness` 即可。从旧版升级请先重新运行 `npm ci`。

## 资料、权限与费用

- 会话与个人记忆保存在本机。推理时，问题和选入上下文的资料会发送给 DeepSeek。跨会话历史引用默认关闭。
- 模型调用及辅助识图、语音等服务可能产生费用。发送前请确认资料范围。朗读公式时可能一并发送隐藏的 LaTeX 注释，请跳过含敏感注释的内容。

[使用指南](Haharness/docs/usage.md) · [已知问题](agent/backlog.md)

## 设计哲学

**让模型做判断。** 模型理解意图，决定如何组织信息、使用工具和完成工作。框架管理权限、资源和执行过程。

**让能力可以复用。** 记忆、上下文、模型和工具可以独立组合。不同应用可以用同一组能力组织自己的工作流程。[本地报告示例](Haharness/examples/local-report/)展示了无需模型的组合调用。

**让用户随时介入。** 你可以改变要求、纠正记忆、核实依据和停止执行。Agent 只能在你授权的范围内行动。

## 版本演进

| 源码版本 | 这次迭代带来的变化 |
| --- | --- |
| [v0.1.0](CHANGELOG.md#v010) | 连续深入的对话、共同维护的个人简介、按需记忆、更简洁的桌面界面，以及联网与附件同时使用。 |
| [v0.0.8](CHANGELOG.md#v008) | 桌面配置 DeepSeek、双模型和思考档位、识图与语音、跨模块能力发现。 |
| [v0.0.6](CHANGELOG.md#v006) | 行内提及、Task、深度研究授权、任务恢复和执行预算。 |
| [v0.0.5](CHANGELOG.md#v005) | 对话中途补充要求、复用附件、统一检索记忆和历史。 |
| [v0.0.4](CHANGELOG.md#v004) | 桌面流式对话、个人记忆、上下文管理、文件阅读和工具调用。 |
| [v0.0.1](CHANGELOG.md#v001) | Hacore 核心、DeepSeek 文本生成和命令行连续对话。 |

[完整版本记录](CHANGELOG.md) · [所有发布](https://github.com/jugugug/Haharness/releases)

[产品目标](Haharness/docs/product.md) · [工程架构](Haharness/docs/architecture.md) · [设计决策](Haharness/docs/decisions/README.md) · [开发计划](Haharness/docs/roadmap.md) · [Apache-2.0](LICENSE)
