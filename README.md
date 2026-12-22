# Haharness

Haharness 让不同的 Agent 产品入口按需使用同一套能力。用户从对话开始，也可以在工作中调用文件处理、代码执行等能力。每个入口决定怎样组织工作、展示进度和让用户介入。

首个可运行的部分是 [Hacore](Haharness/packages/hacore/README.md)。它把一组本地 TypeScript 实现连接起来。当前提供内核、验证程序和测试，尚未接入模型或产品界面。

## 在本地运行

使用 Node.js 22.16 或更新版本和 npm。从本仓库根目录进入工程目录后运行以下命令。已安装依赖时可以跳过 `npm ci`。

```powershell
cd Haharness
npm.cmd ci
npm.cmd run demo
```

如果 npm 默认缓存目录不可写，可以使用 `npm.cmd ci --cache .npm-cache`。示例本身无需联网或配置密钥。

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
| [Haharness/packages/hacore/](Haharness/packages/hacore/) | 内核源码、接入规范、类型和运行测试 |
| [Haharness/examples/local-report/](Haharness/examples/local-report/) | 本地组合与替换示例 |

运行 `npm run build` 编译项目，`npm test` 构建并执行测试，`npm run check` 一次完成测试和示例验收。
