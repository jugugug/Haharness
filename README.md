# Haharness

**让 Agent 接得上前面的工作，也让你随时接得过来。**

Haharness 是一个用 TypeScript 构建的 Agent 运行框架。第一个应用是桌面 Chat。你可以让它翻回之前的讨论、阅读文件、记住偏好，也可以在它回答到一半时改变要求。

[最新源码版 v0.0.6](https://github.com/jugugug/Haharness/releases/latest) · [版本记录](CHANGELOG.md) · [所有标签](https://github.com/jugugug/Haharness/tags) · [使用指南](Haharness/docs/usage.md) · [开发指南](AGENTS.md)

## 我们为什么做 Haharness

昨天讨论了两套出行方案，今天你只想问一句「最后选了哪条路，为什么？」我们希望助手能在你允许的范围里翻回原文，分清备选方案和最终决定。如果你接着说「码头重新开放了，再算一次」，它应该能接着做下去。

- **模型选择行动。** 直接回答、查记忆、读原文，或调用其他工具，由模型根据任务判断。
- **框架保障执行。** Haharness 管理上下文、权限和执行记录。你可以检查依据、补充要求，随时叫停。
- **能力可以复用。** 记忆、模型、工具和执行循环彼此独立。未来换一个工作入口，也能沿用这些能力。
- **按用途找能力。** 助手能查阅本轮可用的操作和公开说明。需要你批准的能力仍会单独申请。[使用方法](Haharness/docs/usage.md#查找可用能力)

## 在本地运行

需要 Node.js 22.16+。从仓库根目录进入 `Haharness/`，运行 `npm ci`，按 [.env.example](Haharness/.env.example) 在该目录的 `.env` 中配置 `DEEPSEEK_API_KEY`。启动只需一条命令。

```sh
npm run haharness
```

在句中输入 `@` 或点击加号，选择「Task」让助手分步推进，或选择「深度研究」允许它按需联网查证。提及只为本次任务提供权限，具体怎么用由助手根据你的问题判断。遇到需要额外授权的操作，它可以先问你。

顶栏可收放侧栏和切换明暗外观。左下角的「设置」提供个性化、记忆管理和快捷键说明。

会话保存在本机。模型推理会把问题和选入上下文的资料发送给 DeepSeek，可能产生 API 费用。详见[资料使用说明](Haharness/docs/usage.md#文件与来源)。
