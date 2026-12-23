# Haharness

从仓库根目录进入项目。开始工作前读 [agent/agent.md](agent/agent.md)，它是所有开发工具共用的协作规范。若工具无法跟随链接，请直接打开该路径。当前实现以源代码、测试和 [README](README.md) 为准。

- Git 根目录在这里。npm 工程在内层 `Haharness/`。使用 Node.js 22.16+，在工程目录运行 `npm ci` 和 `npm run check`。
- 改应用看 `Haharness/apps/`，改能力看 `Haharness/packages/`。先看对应的契约和测试，保留已有工作。
- 默认验证用 `npm run check`，修改桌面端还要运行 `npm run test:desktop`。`npm run chat` 和 `npm run desktop` 中发送的对话会交给 DeepSeek 并产生费用。不要读取、打印、提交或转发本地密钥。
- 新增应用或能力、修改核心时看 [开发清单](agent/development.md)。交接和发布看 [交接与发布](agent/delivery.md)。
- 新工具优先使用这个入口。若工具要求专用规则文件，只引用此入口，避免复制整套规则。
