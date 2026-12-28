<div align="center">
  <img src="Haharness/apps/chat/assets/haharness.png" width="80" alt="Haharness 小驹图标">
  <h1>Haharness</h1>
  <p><strong>让 Agent 接得上前面的工作，也让你随时接得过来。</strong></p>
  <p><a href="https://github.com/jugugug/Haharness/releases/latest">最新源码版 v0.0.8</a> · <a href="#快速开始">快速开始</a> · <a href="#版本演进">版本演进</a> · <a href="Haharness/docs/usage.md">使用指南</a> · <a href="AGENTS.md">开发指南</a></p>
</div>

Haharness 是用 TypeScript 构建的 Agent 运行框架。它的第一个应用是桌面 **Chat**，目前接入 DeepSeek Flash 和 Pro。你可以让助手阅读文件、查证公开资料、记住偏好，也可以在回答途中补充要求，检查它用过的资料和做过的操作。

![桌面 Chat 先找出两场会议的时间冲突，再按新增的换场要求起草通知](Haharness/docs/images/chat-schedule.png)

*桌面界面示例，使用虚构排期和模拟回复。第二轮只需说「再留 10 分钟换场」，无需重述整张日程。*

## v0.0.8 更新了什么

| 你想做的事 | 在 Chat 里怎么做 |
| --- | --- |
| 快速问答或深入推理 | 在「设置 → 模型」验证密钥、查看余额。在输入框切换 Flash / Pro 和思考强度。 |
| 回答到一半时改要求 | 直接追加文字、文件、图片或引用。独立问题可以排到下一轮，单独选模型。 |
| 从扫描件或图片里提取信息 | 选页后确认 OCR，或让 Flash 直接看图。Pro 需要读图时可申请 Flash 辅助。 |
| 查证公开资料 | 开启联网，或通过 `@` 选择深度研究。查看来源，区分检索摘要和实际读过的正文。 |
| 用语音交流 | 录音或选取音频，核对转写草稿后手动发送。回答下方可选择朗读。 |

开发者也可以通过 Hacore 按用途发现不同模块提供的能力。详见[本版全部变化与已知限制](CHANGELOG.md#v008)。

## 快速开始

这是**源码版**，优先在 Windows 上验证。准备 Git、Node.js 22.16+ 和自己的 DeepSeek API Key。首次安装运行以下命令。

```sh
git clone https://github.com/jugugug/Haharness.git
cd Haharness/Haharness
npm ci
npm run haharness
```

以后在内层 `Haharness/` 运行 `npm run haharness` 即可。从旧版升级请先重新执行 `npm ci`。

打开左下角 **设置 → 模型**，填写 API Key，选择「验证并保存」。也可沿用环境变量或 [`.env`](Haharness/.env.example)，本机保存的密钥优先。没有密钥时仍可浏览本地会话。

## 试一段可以中途调整的任务

1. 在输入框输入 `@`，从菜单选择 **Task**，再输入「帮我核对明天的排期，找出冲突，最后写一条群通知」并附上排期表。
2. 任务执行时追加「评审时间不动，两场之间留十分钟」。观察清单如何调整，也可以随时停止。
3. 打开回答下方的「更多」，查看执行诊断。下次继续讨论时，可以引用原文或固定已经确认的决定。

## 资料、权限与费用

- 会话与个人记忆保存在本机。推理时，问题和选入上下文的资料会发送给 DeepSeek。跨会话历史引用默认关闭，可在设置中管理。
- 联网与本地文件有使用边界。以图搜图、OCR、辅助识图和语音服务可能额外发送资料并产生费用。请先检查确认面板中的范围。
- 朗读数学公式时，LaTeX 隐藏注释也可能被发送。包含敏感注释时请跳过朗读。详见[使用指南](Haharness/docs/usage.md)和[已知问题](agent/backlog.md)。

## 版本演进

| 源码版本 | 这次迭代带来的变化 |
| --- | --- |
| [v0.0.8](CHANGELOG.md#v008) | 桌面配置 DeepSeek、双模型和思考档位、连续追加与独立排队、识图与语音、跨模块能力发现。 |
| [v0.0.6](CHANGELOG.md#v006) | 行内提及、Task 清单、深度研究授权、任务恢复和执行预算。 |
| [v0.0.5](CHANGELOG.md#v005) | 对话中途补充要求、复用附件、统一检索记忆和历史、固定决定。 |
| [v0.0.4](CHANGELOG.md#v004) | 桌面流式对话、个人记忆、上下文管理、文件阅读和工具调用。 |
| [v0.0.1](CHANGELOG.md#v001) | Hacore 核心、DeepSeek 文本生成和命令行连续对话。 |

[完整版本记录](CHANGELOG.md) · [所有发布](https://github.com/jugugug/Haharness/releases)

## 设计与开发

我们希望助手能分清「讨论过的方案」和「最终确认的决定」。当条件改变时，你可以翻回原文、修正要求，再让它接着做。

模型决定下一步行动，框架管理上下文、权限、预算和执行记录。Chat 负责组织交互。记忆、模型、工具和执行循环可以独立复用，[本地报告示例](Haharness/examples/local-report/)展示了无需模型的组合调用。

[产品目标](Haharness/docs/product.md) · [工程架构](Haharness/docs/architecture.md) · [设计决策](Haharness/docs/decisions/README.md) · [开发计划](Haharness/docs/roadmap.md) · [Apache-2.0](LICENSE)
