# @haharness/model

向 Hacore 注册 `model.generateText` 文本生成能力。当前实现只请求 DeepSeek。运行在 Node.js 22.16 及以上，使用内置 `fetch`。

对按需提供的工具，宿主可先调用 `validateToolNames(ids)` 检查整组名称是否符合协议且编码后唯一。例如 `abc_d.e` 与 `abc.d_e` 会映射到同一个名称。每次请求编码时仍会检查实际工具。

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
- 输出包括 `text`、服务端返回的 `model`、可选的 `promptTokens`、`totalTokens` 以及服务端 KV Cache 统计 `cacheHitTokens` / `cacheMissTokens`（从 `usage.prompt_cache_hit_tokens` / `prompt_cache_miss_tokens` 或 `prompt_tokens_details.cached_tokens` 解析，缺失时省略且绝不重复计入 `totalTokens`）。仅接收完整的非空文本。
- 使用 [DeepSeek Chat Completions](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/) 的 `deepseek-flash`，关闭思考模式。只将角色和文本作为对话数据发送。
- 每次调用最多发送一次请求。整段回复超时为 60 秒；默认及关闭/低思考档（`off` / `low`）流式回复总超时为 180 秒；高/最高思考档（`high` / `max`）流式回复按连续 180 秒无有效进展（非空白推理、正文或工具调用增量）判定超时，空包与保活不续期。不会跟随重定向或自动重试。失败抛出 `ModelError`，不会把请求头、服务端错误正文或密钥放进错误信息。HTTP 状态的含义见 [官方错误码](https://api-docs.deepseek.com/zh-cn/quick_start/error_codes/)。

## 结构化消息和联网

`generateMessage` 由 `createDeepSeekMessages` 提供。输入包含 messages、tools 和可选的 signal、onDelta。工具 ID 中的点映射为下划线，映射冲突会在本地拒绝。支持流式和整段返回。模型可返回非空最终文本或带 ID 的 toolCalls，arguments 保留 JSON 原文。流式按 index 拼接，等待完整终止事件后才返回调用。下一步必须按调用 ID 提供 tool 消息。模型包不执行客户端函数。

`lookupWeb` 由 `createDeepSeekWeb` 提供，直接调用 DeepSeek 独立的 [Search](https://api-docs.deepseek.com/zh-cn/guides/search/)（`POST /v1/tools/search`，`type: 'text'`）与 [Fetch](https://api-docs.deepseek.com/zh-cn/guides/fetch/)（`POST /v1/tools/fetch`）接口，不触发额外的 Chat Completions 搜索推理，也不在失败时自动回退到另一条付费路径。搜索返回 `mode: 'search'`、公开来源列表（含 `snippet`、`siteName`、`publishedAt`）及空结果容错；抓取校验公开 HTTP/HTTPS 网址后返回 `mode: 'fetch'` 与 Markdown 正文。

`searchImages` 由 `createDeepSeekImageSearch` 提供，调用 `POST /v1/tools/search` 支持 `text_to_image` 与 `image_to_image`（剥离 `data:` 前缀传纯 Base64，可选归一化裁剪区域），仅返回公开来源元数据（标题、网页链接、站点名、尺寸、替代文本），绝不自动下载或加载第三方图片资源。

`recognizeOcr` 由 `createDeepSeekOcr` 提供，调用 `POST /v1/tools/ocr`（`multipart/form-data` 严格仅传 `file` 与 `purpose` 两字段，支持 `text_recognition` 与 `rich_layout_recognition`），按 `index` 排序返回各页提取文字、各页 `finishReason`、总页数 `pageCount` 与 Token 用量；服务端返回空 `pages` 时显式报 `MODEL_EMPTY`，保留 `finish_reason: "length"` 等截断标记与缺页信息，供宿主区分完整识别、截断与不完整响应。

`inspectImage` 由 `createDeepSeekVision` 提供，作为有边界的辅助识图能力（默认调用 `deepseek-flash`，关闭思考、不携带对话历史、不开放工具或自主循环），仅接收 1 至 4 张本地解析后的 PNG/JPEG 数据 URL 和具体问题，返回观察正文与用量统计。

`transcribeAudio` 与 `synthesizeSpeech` 分别由 `createDeepSeekAsr` 与 `createDeepSeekTts` 提供（均仅供宿主显式调用，不注册到 Agent 工具目录）：

- `transcribeAudio` 请求 `POST /v1/tools/asr`（`multipart/form-data`，字段 `file`），在本地严格校验 16-bit PCM WAV（8000–48000 Hz 常用采样率，≤ 120 秒）或 Ogg Opus（`OggS` 魔数），文件上限 8 MiB，支持取消、不重试。
- `synthesizeSpeech` 请求 `POST /v1/tools/tts`（JSON，文本 ≤ 10,000 字且请求体 ≤ 64 KiB，支持 `stella` / `tide` 音色与 `wav` / `pcm` 格式），流式读取二进制音频并校验 WAV 头/长度及中途断流，拒绝被误返为 JSON/文本的响应体。

## 结构化输出与 Beta 前缀续写

`generateText` 与 `generateMessage` 均支持两个默认关闭的显式选项（未传入时普通对话行为不变、不多发请求）：

- `responseFormat: 'json_object'`：发送 `response_format: { type: 'json_object' }`，在本地先校验消息中明确提及 JSON，并在流式与非流式结束时校验响应文本为非空合法的 JSON 对象结构（空白、截断或非对象抛 `MODEL_EMPTY` / `MODEL_PROTOCOL_INVALID`）。
- `prefixCompletion: { prefix, stop? }`：严格隔离路由至 `POST /beta/chat/completions`，在末尾附加 `{ role: 'assistant', content: prefix, prefix: true }` 并可选传 `stop`（1–4 项）；在本地拒绝与工具调用、深度思考、`json_object` 或末尾已是助手消息的组合；返回续写正文（含流式增量）确保不重复前缀，不影响 Chat 既有的继续生成与工具恢复路径。

## 流式调用

传入可选的 `onDelta` 回调开启流式模式。回调只接收新增片段。调用方可以通过 `AbortController.abort()` 停止生成。回调和取消信号只在本地工作，只有完整结束的消息才会作为 Promise 的成功结果返回。流式输出达到长度限制会抛出 ModelError 的子类 OutputLimitError，使用者可以保留已经接收的片段并提供续写操作。

```ts
const controller = new AbortController();
const reply = await core.run(generateText, {
  messages: [{ role: 'user', content: '请解释流式输出。' }],
  onDelta: (text) => process.stdout.write(text),
  signal: controller.signal,
});
```

### 结构化消息的选模与思考强度

`generateMessage` 与 `generateText` 均支持可选的 `model`（默认 `deepseek-flash`，产品目录支持 `deepseek-flash` 与 `deepseek-v4-pro`，通过 `resolveDeepSeekModels` 与 `GET /models` 结果保守求交集，并结合 `effort.supported_levels` 计算各模型可用思考档位；元数据明确给出 `supported_levels: []` 时仅允许关闭思考，元数据缺失时回退静态规格并标记 `effortVerified: false`，另导出 `isEffortSupported` 供宿主校验）。

`generateMessage` 的 `reasoningEffort` 支持 `'off' | 'low' | 'high' | 'max'`（兼容旧版布尔 `thinking`）：关闭时发送 `thinking: { type: 'disabled' }`；开启并指定档位时发送 `thinking: { type: 'enabled' }` 与 `reasoning_effort: 'low' | 'high' | 'max'`。开启后用 `onThinking` 通知收到思考信号，回调不提供原文。适配器遵循 [DeepSeek 思考模式协议](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)，以本轮返回的工具调用数组为弱引用键，在同一个实现内回传工具步骤需要的协议片段。后续步骤要保留原始 `toolCalls` 数组，不要复制或反序列化它。缺失配对时拒绝继续。思考正文不进入普通历史、事件或导出。纯文本和独立网页查询仍关闭思考。

## 图像与输入用量

结构化 `generateMessage` 的 user 消息可带 `images`，适配器将正文和最多 4 张本地 PNG 或 JPEG 数据 URL 依次编码为[视觉输入](https://api-docs.deepseek.com/zh-cn/guides/vision/)。不接受远程图片地址，普通 `generateText` 不接受图片。返回的 `promptTokens` 来自服务端本次输入统计，缺失时不估填。`totalTokens` 还包括输出。

DeepSeek 结构化调用只认工具协议字段。适配器检查混入普通回答的 DSML 调用标记，包含跨流式片段的标记。遇到异常时中止并提示重试，不把正文解析为可执行操作。

ModelError.code 提供可机器识别的协议、网络、超时、服务端、限流、认证、余额不足（`MODEL_BALANCE`）、空输出及截断等分类。单次适配器不重试，恢复由调用方在任务预算内选择。协议泄漏不传给正文，也不执行。

## 账户验证与余额查询

DeepSeek 厂商实现归入 `src/deepseek/`，通过包公开入口导出 `listDeepSeekModels`、`getDeepSeekBalance` 与 `verifyDeepSeekAccount`：

- `listDeepSeekModels` 请求 `GET /models`，保守解析可用模型与可选元数据（窗口大小、输入输出模态及 `effort.supported_levels` / `effort.default_level` 等），不发送对话或试聊。
- `getDeepSeekBalance` 请求 `GET /user/balance`，返回账户是否可用与分币种余额明细（总额、赠金、充值）。字段缺失或格式异常时显式报 `MODEL_PROTOCOL_INVALID`，绝不把缺失值显示为零。
- `verifyDeepSeekAccount` 依次验证模型列表与余额；若余额查询单独出现非鉴权失败，保留已验证模型并带回错误详情。这些管理函数仅供宿主使用，不注册到 Agent 工具目录。
