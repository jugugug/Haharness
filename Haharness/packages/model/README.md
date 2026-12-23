# @haharness/model

向 Hacore 注册 `model.generateText` 文本生成能力。当前实现只请求 DeepSeek。运行在 Node.js 22.16 及以上，使用内置 `fetch`。

```ts
import { createHacore } from '@haharness/hacore';
import { createDeepSeek, generateText } from '@haharness/model';

const core = createHacore();
core.register(generateText, createDeepSeek({ apiKey: process.env.DEEPSEEK_API_KEY ?? '' }));
const reply = await core.run(generateText, {
  messages: [{ role: 'user', content: '你好' }],
});
console.log(reply.text);
```

- 输入是当前请求的完整 `messages`，支持 `system`、`user` 和 `assistant` 三种文本消息。调用方负责会话历史。
- 输出包括 `text`、服务端返回的 `model` 和可选的 `totalTokens`。仅接收完整的非空文本。
- 使用 [DeepSeek Chat Completions](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/) 的 `deepseek-flash`，关闭思考模式。只将角色和文本作为对话数据发送。
- 每次调用最多发送一次请求。整段回复超时为 60 秒，流式回复总超时为 180 秒。不会跟随重定向或自动重试。失败抛出 `ModelError`，不会把请求头、服务端错误正文或密钥放进错误信息。HTTP 状态的含义见 [官方错误码](https://api-docs.deepseek.com/zh-cn/quick_start/error_codes/)。

## 流式调用

传入可选的 `onDelta` 回调开启流式模式。回调只接收新增片段。调用方可以通过 `AbortController.abort()` 停止生成。回调和取消信号只在本地工作，只有完整结束的消息才会作为 Promise 的成功结果返回。

```ts
const controller = new AbortController();
const reply = await core.run(generateText, {
  messages: [{ role: 'user', content: '请解释流式输出。' }],
  onDelta: (text) => process.stdout.write(text),
  signal: controller.signal,
});
```
