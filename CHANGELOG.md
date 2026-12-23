# Haharness 版本记录

## v0.0.1

首个源码版本。使用 Node.js 22.16+ 和 npm，从仓库根目录进入 `Haharness/`，运行 `npm ci` 和 `npm run check` 即可在本机验证。

- Hacore 提供类型化契约、组合调用、按需加载和运行中的实现替换。
- 模型包通过 `model.generateText` 提供 DeepSeek 文本生成能力。
- 命令行 Chat 支持一次问答和连续对话。模型请求发往 DeepSeek，使用自备的 API Key，可能产生费用。
- 本地报告示例展示按需加载和替换。自动化测试与示例不调用付费 API。

会话仅保留在当前进程内，回复按整段返回。首版未提供桌面安装包、工具调用或云端任务。源码采用 Apache-2.0 许可证。
