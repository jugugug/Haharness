import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHacore } from '@haharness/hacore';
import { createDeepSeekMessages, createDeepSeekWeb, generateMessage, lookupWeb, ModelError } from '@haharness/model';

const options = { apiKey: 'offline' };
const base = { tools: [{ id: 'memory.search', description: '检索', parameters: { type: 'object' } }],
  messages: [{ role: 'user', content: '你好' }] } as const;

test('流式多调用按序号重组，完整回传调用及结果，工具定义不含本地字段', async (t) => {
  const core = createHacore();
  core.register(generateMessage, createDeepSeekMessages(options));
  const part = (index: number) => ({ index, id: 'id' + index, type: 'function',
    function: { name: 'memory_search', arguments: '{' } });
  const chunk = (tool_calls: unknown[], finish_reason: string | null = null) =>
    'data: ' + JSON.stringify({ model: 'test', choices: [{ delta: { tool_calls }, finish_reason }] }) + '\n\n';
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const { messages, stream, tools } = JSON.parse(String(init.body));
    assert.equal(tools[0].function.name, 'memory_search');
    if (stream) return new Response(chunk([part(1), part(0)]) +
      chunk([0, 1].map((index) => ({ index, function: { arguments: '}' } })), 'tool_calls') + 'data: [DONE]\n\n');
    assert.equal(messages[1].tool_calls[0].function.arguments, '{}');
    assert.equal(messages[2].tool_call_id, 'id0');
    return Response.json({ model: 'test', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '完成' } }] });
  });
  const first = await core.run(generateMessage, { ...base, onDelta() {} });
  assert.deepEqual(first.toolCalls?.map((c) => c.id), ['id0', 'id1']);
  const second = await core.run(generateMessage, { ...base, messages: [...base.messages,
    { role: 'assistant', content: '', toolCalls: first.toolCalls! },
    ...first.toolCalls!.map(({ id }) => ({ role: 'tool' as const, callId: id, content: 'ok' }))] });
  assert.equal(second.text, '完成');
});

test('整段调用解析、未声明工具、冲突和未配对拒绝', async (t) => {
  const core = createHacore();
  core.register(generateMessage, createDeepSeekMessages(options));
  t.mock.method(globalThis, 'fetch', async () => Response.json({ model: 'test',
    choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
      tool_calls: [{ id: '1', type: 'function', function: { name: 'memory_search', arguments: '{}' } }] } }] }));
  assert.equal((await core.run(generateMessage, base)).toolCalls?.[0]?.name, 'memory.search');
  await assert.rejects(core.run(generateMessage, { ...base, tools: [] }), ModelError);
  await assert.rejects(core.run(generateMessage, { ...base, tools: [...base.tools, ...base.tools] }), /冲突/);
  await assert.rejects(core.run(generateMessage, { ...base, messages: [{ role: 'tool', callId: '1', content: 'a' }] }), /配对/);
});

test('独立搜索与抓取只走 /v1/tools 端点，不走对话推理且校验响应结构', async (t) => {
  const core = createHacore();
  core.register(lookupWeb, createDeepSeekWeb(options));
  let broken = false;
  const page = { url: 'https://example.org/', title: '示例' };
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    const target = String(url);
    calls.push(target);
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer offline');
    if (broken) return Response.json({ invalid: true });
    if (target.endsWith('/v1/tools/search')) {
      const body = JSON.parse(String(init.body));
      assert.equal(body.type, 'text');
      return Response.json({ results: [{ url: page.url, title: page.title, snippet: '摘要' }] });
    }
    if (target.endsWith('/v1/tools/fetch')) {
      const body = JSON.parse(String(init.body));
      assert.equal(body.url, page.url);
      return Response.json({ title: page.title, content: '# 示例正文' });
    }
    throw new Error('unexpected endpoint: ' + target);
  });
  const request = { text: page.url, signal: new AbortController().signal };
  const searched = await core.run(lookupWeb, { ...request, kind: 'search' });
  assert.equal(searched.mode, 'search');
  assert.equal(searched.pages[0]?.url, page.url);
  assert.equal(searched.pages[0]?.title, page.title);
  const fetched = await core.run(lookupWeb, { ...request, kind: 'read' });
  assert.equal(fetched.mode, 'fetch');
  assert.equal(fetched.text, '# 示例正文');
  assert.deepEqual(fetched.pages, [page]);
  assert.ok(calls.every((c) => !c.includes('/chat/completions')));
  broken = true;
  await assert.rejects(core.run(lookupWeb, { ...request, kind: 'read' }), /网页抓取/);
});

test('思考按请求开启，工具链仅在本轮回传协议片段，不混入可见消息', async (t) => {
  const core = createHacore();
  core.register(generateMessage, createDeepSeekMessages(options));
  const observed: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    observed.push(body);
    if (observed.length === 1) {
      const part = (delta: unknown, finish_reason: string | null = null) => 'data: ' +
        JSON.stringify({ model: 'test', choices: [{ delta, finish_reason }] }) + '\n\n';
      return new Response(part({ reasoning_content: 'marker-' }) + part({ reasoning_content: 'one',
        tool_calls: [{ index: 0, id: 'x', type: 'function', function: { name: 'memory_search', arguments: '{}' } }]
      }, 'tool_calls') + 'data: [DONE]\n\n');
    }
    if (observed.length === 2) return Response.json({ model: 'test', choices: [{ finish_reason: 'tool_calls',
      message: { role: 'assistant', content: null, reasoning_content: 'marker-two',
        tool_calls: [{ id: 'y', type: 'function', function: { name: 'memory_search', arguments: '{}' } }] } }] });
    return Response.json({ model: 'test', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '结束' } }] });
  });
  let visible = '', starts = 0;
  const first = await core.run(generateMessage, { ...base, thinking: true,
    onThinking: () => starts++, onDelta: (text) => { visible += text; } });
  assert.equal(visible, '');
  assert.equal(starts, 1);
  assert.doesNotMatch(JSON.stringify(first), /marker/);
  const history = [...base.messages, { role: 'assistant', content: '', toolCalls: first.toolCalls! },
    { role: 'tool', callId: 'x', content: 'ok' }] as const;
  const next = await core.run(generateMessage, { ...base, thinking: true, messages: history });
  await core.run(generateMessage, { ...base, thinking: true, messages: [...history,
    { role: 'assistant', content: '', toolCalls: next.toolCalls! }, { role: 'tool', callId: 'y', content: 'ok' }] });
  await core.run(generateMessage, base);
  assert.deepEqual(observed[0]?.thinking, { type: 'enabled' });
  assert.match(JSON.stringify(observed[2]), /marker-one.*marker-two/);
  assert.deepEqual(observed[3]?.thinking, { type: 'disabled' });
  assert.doesNotMatch(JSON.stringify(observed[3]), /marker/);
});

test('思考请求被拒时明确提示，不自动重发付费请求', async (t) => {
  const core = createHacore();
  core.register(generateMessage, createDeepSeekMessages(options));
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 400 }));
  await assert.rejects(core.run(generateMessage, { ...base, thinking: true }), /深度思考/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('模型将调用标记错发为正文时，中止且不将跨片段的协议内容交给 UI', async (t) => {
  const core = createHacore();
  core.register(generateMessage, createDeepSeekMessages(options));
  const chunks: string[] = [];
  t.mock.method(globalThis, 'fetch', async () => new Response(['<｜', '｜DS', 'ML｜｜ calls>private'].map((content) =>
    'data: ' + JSON.stringify({ model: 'mock', choices: [{ delta: { content } }] }) + '\n\n').join('')));
  await assert.rejects(core.run(generateMessage, { ...base, onDelta: (s) => chunks.push(s) }), /工具调用/);
  assert.deepEqual(chunks, []);
});
