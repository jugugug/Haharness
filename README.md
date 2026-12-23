# Haharness

[v0.0.1 发布说明](CHANGELOG.md#v001) · [Apache-2.0](LICENSE) · [开发指南](AGENTS.md)

Haharness 是一个使用 TypeScript 构建的 Agent Harness。不同入口可以复用同一套能力，各自决定如何组织工作、展示进度和让用户介入。

当前开发版在 [Chat](Haharness/apps/chat/) 中提供 Electron 桌面窗口和命令行两个入口。它们共用 [Hacore](Haharness/packages/hacore/README.md) 和 [模型能力](Haharness/packages/model/README.md)，目前只接入 DeepSeek。桌面端已支持流式输出，已发布的 v0.0.1 仅提供命令行。

## 在本地运行

需要 Node.js 22.16 或更新版本和 npm。以下命令从仓库根目录开始。在 Windows PowerShell 中如果执行策略限制了 `npm`，可以使用 `npm.cmd`。

```powershell
cd Haharness
npm ci
npm run check
```

如果 npm 默认缓存目录不可写，可以使用 `npm ci --cache .npm-cache`。首次安装需要获取开发依赖。安装后，构建、测试与本地示例无需 API Key。

### 使用 Chat

在工程目录 `Haharness/` 下的 `.env` 中填写 `DEEPSEEK_API_KEY`。没有此文件时复制 [.env.example](Haharness/.env.example) 创建。已有同名环境变量时优先读取环境变量。不要提交密钥。

两个入口都会把当前问题和本会话已完成的历史问答发送给 DeepSeek，按 API 用量计费。遇到 HTTP 402 时，请检查 [DeepSeek 开放平台](https://platform.deepseek.com/) 的 API 余额。

#### 桌面窗口

在工程目录执行 `npm run desktop`。首次启动可能需要联网下载 Electron 运行时。窗口可以在没有 API Key 时打开。更新配置后重启应用使其生效。

| 操作 | 快捷键或入口 |
| --- | --- |
| 发送、换行、停止 | Enter、Shift+Enter、输入框的停止按钮 |
| 新建、搜索 | Ctrl+N、Ctrl+K |
| 显示或隐藏侧栏 | Ctrl+B 或侧栏切换按钮，拖动右边缘调宽 |
| 改名或删除 | 对话旁的省略号 |

桌面历史以 SQLite 明文保存在当前系统用户的 Electron 数据目录下（Windows 默认路径为 `%APPDATA%\Haharness\chats.sqlite`）。不在仓库内，不同步到云端。停止和失败轮次会标注状态，不进入后续模型上下文。关闭窗口结束运行，未结束的轮次不会保存。

运行 `npm run test:desktop` 可在独立临时目录启动 Electron 交互测试，模拟模型响应，不产生 API 用量。测试截图保存在 `build/`。

#### 命令行

```powershell
# 一次问答，收到回复后退出
npm run chat -- "用一句话介绍你自己"

# 终端连续对话，输入 /exit 退出
npm run chat
```

终端按整段显示回复、模型名和接口返回的总 token 数（如有）。命令行历史只保存在进程内，退出后清空。

### 离线演示

运行 `npm run demo`。本地报告示例和自动化测试不读取密钥、不调用真实模型。

```text
简报 共 3 项检查
按需加载失败详情模块
详报 共 3 项检查，失败项为导出报告
替换摘要后的详报 通过 2/3，失败项为导出报告
```

[示例](Haharness/examples/local-report/index.ts) 给三份报告传入同一组固定数据。简报跳过详情，详报首次使用详情时才加载模块，第三次只更换摘要实现。输出中的失败项来自示例数据。程序用断言检查结果和实际加载次数。

## 工程导航

| 位置 | 内容 |
| --- | --- |
| [agent/agent.md](agent/agent.md) | 开发与协作约定 |
| [Haharness/](Haharness/) | 整个产品的 npm 工作区，所有命令在这里执行 |
| [Haharness/docs/architecture.md](Haharness/docs/architecture.md) | 产品、能力包和内核的依赖关系 |
| [Haharness/apps/chat/](Haharness/apps/chat/) | Electron 客户端、命令行与共享会话逻辑 |
| [Haharness/packages/model/](Haharness/packages/model/) | 文本生成契约与 DeepSeek 实现 |
| [Haharness/packages/hacore/](Haharness/packages/hacore/) | 内核源码、接入规范、类型和运行测试 |
| [Haharness/examples/local-report/](Haharness/examples/local-report/) | 本地组合与替换示例 |

运行 `npm run build` 编译项目，`npm test` 构建并执行测试，`npm run check` 一次完成测试和示例验收。
