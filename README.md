# Haharness

[v0.0.1 发布说明](CHANGELOG.md#v001) · [Apache-2.0](LICENSE) · [开发指南](AGENTS.md)

Haharness 是一个使用 TypeScript 构建的 Agent Harness。不同入口可以复用同一套能力，各自决定如何组织工作、展示进度和让用户介入。

当前可以在终端使用 [Chat](Haharness/apps/chat/)。Chat 通过 [Hacore](Haharness/packages/hacore/README.md) 调用 [模型能力](Haharness/packages/model/README.md)，目前只接入 DeepSeek。应用在本地运行，模型推理需要联网。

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

```powershell
# 一次问答，收到回复后退出
npm run chat -- "用一句话介绍你自己"

# 终端连续对话，输入 /exit 退出
npm run chat
```

每次提问都会把本次会话的历史和当前问题发给 DeepSeek，按 API 用量计费。历史只保存在进程内，退出后清空。终端会显示回复、模型名和接口返回的总 token 数（如有）。遇到 HTTP 402 时，请检查 [DeepSeek 开放平台](https://platform.deepseek.com/) 的 API 余额。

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
| [Haharness/apps/chat/](Haharness/apps/chat/) | 命令行入口与会话历史 |
| [Haharness/packages/model/](Haharness/packages/model/) | 文本生成契约与 DeepSeek 实现 |
| [Haharness/packages/hacore/](Haharness/packages/hacore/) | 内核源码、接入规范、类型和运行测试 |
| [Haharness/examples/local-report/](Haharness/examples/local-report/) | 本地组合与替换示例 |

运行 `npm run build` 编译项目，`npm test` 构建并执行测试，`npm run check` 一次完成测试和示例验收。
