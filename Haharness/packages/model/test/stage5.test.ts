import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHacore } from '@haharness/hacore';
import {
  createDeepSeek,
  createDeepSeekAsr,
  createDeepSeekMessages,
  createDeepSeekTts,
  generateMessage,
  generateText,
  ModelError,
  synthesizeSpeech,
  transcribeAudio,
} from '@haharness/model';

const options = { apiKey: 'sk-test-stage5' };

function makePcmWav(sampleRate = 16000, samples = 320, declaredSizeOverride?: number): Uint8Array {
  const dataBytes = samples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const put = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  put(0, 'RIFF');
  view.setUint32(4, declaredSizeOverride ?? (36 + dataBytes), true);
  put(8, 'WAVE');
  put(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  put(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples; i++) {
    view.setInt16(44 + i * 2, Math.round(Math.sin(i / 8) * 10000), true);
  }
  return new Uint8Array(buf);
}

test('createDeepSeekAsr: 支持 16-bit PCM WAV 与 Ogg Opus，本地校验格式/大小/时长，支持取消与错误映射', async (t) => {
  const core = createHacore();
  core.register(transcribeAudio, createDeepSeekAsr(options));

  let mode: 'ok' | 'empty' | 'http429' | 'abort' = 'ok';
  let seenFileName = '';
  const mockFetch = t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    assert.equal(String(url), 'https://api.deepseek.com/v1/tools/asr');
    assert.ok(init.body instanceof FormData);
    const file = init.body.get('file') as File;
    seenFileName = file.name;
    if (mode === 'abort') {
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')));
      });
    }
    if (mode === 'http429') return new Response('', { status: 429 });
    if (mode === 'empty') return Response.json({ request_id: 'asr-empty', text: '   ', duration_ms: 500 });
    return Response.json({ request_id: 'asr-1', text: '请帮我核对项目进度', duration_ms: 1420 });
  });

  const wav = makePcmWav(16000, 1600);
  const wavRes = await core.run(transcribeAudio, { fileName: 'clip.wav', mimeType: 'audio/wav', bytes: wav });
  assert.equal(seenFileName, 'clip.wav');
  assert.equal(wavRes.requestId, 'asr-1');
  assert.equal(wavRes.text, '请帮我核对项目进度');
  assert.equal(wavRes.durationMs, 1420);

  // Ogg Opus 合法魔数
  const ogg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00, 0x01, 0x02]);
  const oggRes = await core.run(transcribeAudio, { fileName: 'voice.ogg', mimeType: 'audio/ogg', bytes: ogg });
  assert.equal(oggRes.text, '请帮我核对项目进度');

  // 非法格式/超限采样率/超大文件/空数据在本地拒绝，零外发
  const countBefore = mockFetch.mock.callCount();
  await assert.rejects(core.run(transcribeAudio, {
    fileName: 'song.mp3', mimeType: 'audio/mpeg', bytes: new Uint8Array([0x49, 0x44, 0x33, 0x03]),
  }), ModelError);
  await assert.rejects(core.run(transcribeAudio, {
    fileName: 'bad-rate.wav', mimeType: 'audio/wav', bytes: makePcmWav(11025, 100),
  }), /采样率/);
  await assert.rejects(core.run(transcribeAudio, {
    fileName: 'huge.wav', mimeType: 'audio/wav', bytes: new Uint8Array(8 * 1024 * 1024 + 1),
  }), /8 MiB/);
  // 模拟超 120 秒 WAV 头
  const tooLongWav = makePcmWav(8000, 100);
  new DataView(tooLongWav.buffer).setUint32(40, 8000 * 2 * 130, true);
  // dataSize 受实际字节约束，只有当实际字节也超 120 秒才触发时长限制；用 8000 Hz 121 秒 (~1.93 MB) 真实验证
  await assert.rejects(core.run(transcribeAudio, {
    fileName: 'long.wav', mimeType: 'audio/wav', bytes: makePcmWav(8000, 8000 * 121),
  }), /120 秒/);
  assert.equal(mockFetch.mock.callCount(), countBefore);

  mode = 'empty';
  await assert.rejects(core.run(transcribeAudio, { fileName: 'a.wav', mimeType: 'audio/wav', bytes: wav }),
    (e: unknown) => e instanceof ModelError && e.code === 'MODEL_EMPTY');

  mode = 'http429';
  const before429 = mockFetch.mock.callCount();
  await assert.rejects(core.run(transcribeAudio, { fileName: 'a.wav', mimeType: 'audio/wav', bytes: wav }),
    (e: unknown) => e instanceof ModelError && e.code === 'MODEL_RATE_LIMIT');
  assert.equal(mockFetch.mock.callCount(), before429 + 1);

  mode = 'abort';
  const ac = new AbortController();
  const pending = core.run(transcribeAudio, { fileName: 'a.wav', mimeType: 'audio/wav', bytes: wav, signal: ac.signal });
  setTimeout(() => ac.abort(), 15);
  await assert.rejects(pending, (e: unknown) => e instanceof ModelError && e.message.includes('已停止生成'));
});

test('createDeepSeekTts: 合成 WAV/PCM 音频，检测中途断流与非法内容类型，校验长度并支持取消', async (t) => {
  const core = createHacore();
  core.register(synthesizeSpeech, createDeepSeekTts(options));

  const wavBytes = makePcmWav(24000, 240);
  let mode: 'wav' | 'pcm' | 'truncatedWav' | 'jsonBody' | 'http503' | 'abort' = 'wav';
  const bodies: Record<string, unknown>[] = [];

  const mockFetch = t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    assert.equal(String(url), 'https://api.deepseek.com/v1/tools/tts');
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    if (mode === 'abort') {
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')));
      });
    }
    if (mode === 'http503') return new Response('', { status: 503 });
    if (mode === 'jsonBody') return Response.json({ error: 'unexpected' });
    if (mode === 'truncatedWav') {
      const broken = makePcmWav(24000, 100, 50_000);
      return new Response(new Blob([broken]), { headers: { 'Content-Type': 'audio/wav' } });
    }
    if (mode === 'pcm') {
      return new Response(new Blob([new Uint8Array([0, 1, 2, 3, 4, 5])]), { headers: { 'Content-Type': 'audio/pcm' } });
    }
    return new Response(new Blob([wavBytes]), { headers: { 'Content-Type': 'audio/wav' } });
  });

  const wavRes = await core.run(synthesizeSpeech, { text: '你好，这是朗读测试。', voiceId: 'tide', format: 'wav', filterMarkdown: true });
  assert.equal(wavRes.format, 'wav');
  assert.equal(wavRes.mimeType, 'audio/wav');
  assert.deepEqual(wavRes.audio, wavBytes);
  assert.deepEqual(bodies[0], { text: '你好，这是朗读测试。', voice_id: 'tide', format: 'wav', filter_markdown: true });

  mode = 'pcm';
  const pcmRes = await core.run(synthesizeSpeech, { text: 'PCM 样本', format: 'pcm' });
  assert.equal(pcmRes.format, 'pcm');
  assert.equal(pcmRes.audio.byteLength, 6);

  // 本地参数拦截
  const countBefore = mockFetch.mock.callCount();
  await assert.rejects(core.run(synthesizeSpeech, { text: '   ' }), ModelError);
  await assert.rejects(core.run(synthesizeSpeech, { text: '字'.repeat(10_001) }), /10,000/);
  assert.equal(mockFetch.mock.callCount(), countBefore);

  // 中途断流 WAV 与误返 JSON 均拒绝
  mode = 'truncatedWav';
  await assert.rejects(core.run(synthesizeSpeech, { text: '断流测试' }), (e: unknown) =>
    e instanceof ModelError && e.code === 'MODEL_NETWORK' && /中途断开/.test(e.message));

  mode = 'jsonBody';
  await assert.rejects(core.run(synthesizeSpeech, { text: '错误体测试' }), (e: unknown) =>
    e instanceof ModelError && e.code === 'MODEL_PROTOCOL_INVALID');

  mode = 'http503';
  await assert.rejects(core.run(synthesizeSpeech, { text: '服务异常' }), (e: unknown) =>
    e instanceof ModelError && e.code === 'MODEL_SERVER');

  mode = 'abort';
  const ac = new AbortController();
  const pending = core.run(synthesizeSpeech, { text: '取消测试', signal: ac.signal });
  setTimeout(() => ac.abort(), 15);
  await assert.rejects(pending, (e: unknown) => e instanceof ModelError && e.message.includes('已停止生成'));
});

test('JSON Output: 显式开启发送 response_format 并校验合法 JSON 对象，拒绝空白/截断/非对象，默认关闭不改变普通请求', async (t) => {
  const core = createHacore();
  core.register(generateText, createDeepSeek(options));
  core.register(generateMessage, createDeepSeekMessages(options));

  const seen: { url: string; body: Record<string, unknown> }[] = [];
  let replyContent = '{"ok":true,"items":["a"]}';
  let finishReason = 'stop';

  const mockFetch = t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    seen.push({ url: String(url), body });
    if (body.stream) {
      const sse =
        'data: ' + JSON.stringify({ model: 'deepseek-flash', choices: [{ delta: { content: replyContent }, finish_reason: null }] }) + '\n\n' +
        'data: ' + JSON.stringify({ model: 'deepseek-flash', choices: [{ delta: {}, finish_reason: finishReason }] }) + '\n\n' +
        'data: [DONE]\n\n';
      return new Response(sse);
    }
    return Response.json({
      model: 'deepseek-flash',
      choices: [{ finish_reason: finishReason, message: { role: 'assistant', content: replyContent } }],
    });
  });

  // 默认普通请求：不含 response_format
  const plain = await core.run(generateText, { messages: [{ role: 'user', content: '你好' }] });
  assert.equal('response_format' in seen[0]!.body, false);
  assert.equal(plain.text, replyContent);

  // 开启 JSON Output（整段 + 流式）
  const jsonRes = await core.run(generateText, {
    messages: [{ role: 'user', content: '请以 JSON 返回结果' }],
    responseFormat: 'json_object',
  });
  assert.deepEqual(seen[1]!.body.response_format, { type: 'json_object' });
  assert.deepEqual(JSON.parse(jsonRes.text), { ok: true, items: ['a'] });

  let streamed = '';
  const streamJson = await core.run(generateMessage, {
    messages: [{ role: 'user', content: '请输出 json 格式' }],
    tools: [],
    responseFormat: 'json_object',
    onDelta: (d) => { streamed += d; },
  });
  assert.deepEqual(JSON.parse(streamJson.text), { ok: true, items: ['a'] });
  assert.equal(streamed, replyContent);

  // 提示词未提 JSON 时本地拒绝，零网络请求
  const beforeNoMention = mockFetch.mock.callCount();
  await assert.rejects(core.run(generateText, {
    messages: [{ role: 'user', content: '列出三项' }],
    responseFormat: 'json_object',
  }), /提及 JSON/);
  assert.equal(mockFetch.mock.callCount(), beforeNoMention);

  // 截断/无效 JSON、非对象 JSON、空白均拒绝
  replyContent = '{"broken": ';
  await assert.rejects(core.run(generateText, {
    messages: [{ role: 'user', content: '返回 JSON' }],
    responseFormat: 'json_object',
  }), (e: unknown) => e instanceof ModelError && e.code === 'MODEL_PROTOCOL_INVALID');

  replyContent = '[1, 2, 3]';
  await assert.rejects(core.run(generateText, {
    messages: [{ role: 'user', content: '返回 JSON' }],
    responseFormat: 'json_object',
  }), (e: unknown) => e instanceof ModelError && e.code === 'MODEL_PROTOCOL_INVALID');

  replyContent = '   ';
  await assert.rejects(core.run(generateText, {
    messages: [{ role: 'user', content: '返回 JSON' }],
    responseFormat: 'json_object',
  }), (e: unknown) => e instanceof ModelError && e.code === 'MODEL_EMPTY');
});

test('Beta 对话前缀续写: 隔离走 /beta/chat/completions，传 prefix:true 与 stop，续写不重复前缀，拒绝不支持组合', async (t) => {
  const core = createHacore();
  core.register(generateText, createDeepSeek(options));
  core.register(generateMessage, createDeepSeekMessages(options));

  const seen: { url: string; body: Record<string, unknown> }[] = [];
  let serverReply = 'def add(a, b):\n    return a + b';

  const mockFetch = t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    seen.push({ url: String(url), body });
    if (body.stream) {
      const part1 = serverReply.slice(0, 6);
      const part2 = serverReply.slice(6);
      const sse =
        'data: ' + JSON.stringify({ model: 'deepseek-flash', choices: [{ delta: { content: part1 }, finish_reason: null }] }) + '\n\n' +
        'data: ' + JSON.stringify({ model: 'deepseek-flash', choices: [{ delta: { content: part2 }, finish_reason: 'stop' }] }) + '\n\n' +
        'data: [DONE]\n\n';
      return new Response(sse);
    }
    return Response.json({
      model: 'deepseek-flash',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: serverReply } }],
    });
  });

  // 1. 正常 Beta 前缀续写
  const prefix = '```python\n';
  const res = await core.run(generateText, {
    messages: [{ role: 'user', content: '写一个加法函数' }],
    prefixCompletion: { prefix, stop: ['```'] },
  });
  assert.equal(seen[0]!.url, 'https://api.deepseek.com/beta/chat/completions');
  const msgs = seen[0]!.body.messages as Record<string, unknown>[];
  assert.deepEqual(msgs.at(-1), { role: 'assistant', content: prefix, prefix: true });
  assert.deepEqual(seen[0]!.body.stop, ['```']);
  assert.equal(res.text, serverReply);
  assert.ok(!res.text.startsWith(prefix));

  // 2. 服务端误回显前缀时（含流式），去重确保不重复前缀
  serverReply = prefix + 'print(1 + 2)';
  let streamed = '';
  const deduped = await core.run(generateText, {
    messages: [{ role: 'user', content: '打印 1+2' }],
    prefixCompletion: { prefix },
    onDelta: (d) => { streamed += d; },
  });
  assert.equal(deduped.text, 'print(1 + 2)');
  assert.equal(streamed, 'print(1 + 2)');

  // 3. 不支持组合本地拒绝，零外发
  const countBefore = mockFetch.mock.callCount();
  await assert.rejects(core.run(generateText, {
    messages: [{ role: 'user', content: '写代码' }],
    prefixCompletion: { prefix: '   ' },
  }), ModelError);
  await assert.rejects(core.run(generateText, {
    messages: [{ role: 'user', content: '请输出 JSON' }],
    responseFormat: 'json_object',
    prefixCompletion: { prefix: '{' },
  }), /同时启用/);
  await assert.rejects(core.run(generateMessage, {
    messages: [{ role: 'user', content: '查一下' }],
    tools: [{ id: 'a.b', description: 'd', parameters: { type: 'object' } }],
    prefixCompletion: { prefix: '好的：' },
  }), /工具调用/);
  await assert.rejects(core.run(generateMessage, {
    messages: [{ role: 'user', content: '思考一下' }],
    tools: [],
    thinking: true,
    prefixCompletion: { prefix: '结论：' },
  }), /深度思考/);
  await assert.rejects(core.run(generateText, {
    messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }],
    prefixCompletion: { prefix: 'c' },
  }), /最后一条消息/);
  assert.equal(mockFetch.mock.callCount(), countBefore);
});

test('KV Cache 用量统计: 准确解析命中/未命中与 cached_tokens 回退，缺失记未知且不重复计入 totalTokens', async (t) => {
  const core = createHacore();
  core.register(generateText, createDeepSeek(options));

  let usage: Record<string, unknown> = {
    prompt_tokens: 1000,
    completion_tokens: 200,
    total_tokens: 1200,
    prompt_cache_hit_tokens: 768,
    prompt_cache_miss_tokens: 232,
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    model: 'deepseek-flash',
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '完成' } }],
    usage,
  }));

  const full = await core.run(generateText, { messages: [{ role: 'user', content: '测试缓存统计' }] });
  assert.equal(full.promptTokens, 1000);
  assert.equal(full.totalTokens, 1200);
  assert.equal(full.cacheHitTokens, 768);
  assert.equal(full.cacheMissTokens, 232);

  // 回退 prompt_tokens_details.cached_tokens，未返回 miss 时保持 undefined
  usage = {
    prompt_tokens: 500,
    total_tokens: 600,
    prompt_tokens_details: { cached_tokens: 256 },
  };
  const fallback = await core.run(generateText, { messages: [{ role: 'user', content: '回退字段' }] });
  assert.equal(fallback.totalTokens, 600);
  assert.equal(fallback.cacheHitTokens, 256);
  assert.equal(fallback.cacheMissTokens, undefined);

  // 完全缺失缓存字段时绝不虚报为 0
  usage = { prompt_tokens: 120, total_tokens: 160 };
  const absent = await core.run(generateText, { messages: [{ role: 'user', content: '无缓存字段' }] });
  assert.equal(absent.totalTokens, 160);
  assert.equal(absent.cacheHitTokens, undefined);
  assert.equal(absent.cacheMissTokens, undefined);
});
