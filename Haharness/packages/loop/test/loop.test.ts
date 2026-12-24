import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore } from '@haharness/hacore';
import { generateMessage, type MessageInput, type GeneratedMessage } from '@haharness/model';
import { boundedLoop, runLoop, LoopLimit } from '@haharness/loop';
import { createCatalog, defineTool } from '@haharness/tools';

const call = (id: string, args = '{}') => ({ id, arguments: args, name: 'demo.read' });
const reply = { text: '完成', model: 'offline', totalTokens: 5 };
function fixture(provider: (request: MessageInput) => GeneratedMessage) {
  let runs = 0;
  const core = createHacore();
  core.register(generateMessage, provider);
  core.register(runLoop, boundedLoop);
  const stop = new AbortController();
  const catalog = createCatalog([defineTool({
    id: 'demo.read', title: '读取', description: '读取数据', fields: {},
    effects: { writes: false, network: false },
    execute() { runs++; return { data: '信息', summary: '私有摘要' }; },
  })], () => true);
  const input = { signal: stop.signal, messages: [], catalog };
  return { core, stop, input, runs: () => runs };
}

test('同批调用完整配对，坏参数反馈给模型，收起工具后输出最终回答', async () => {
  const f = fixture(({ messages, tools }) => {
    if (!messages.length) return { ...reply, text: '', toolCalls: [call('1'), call('2', '{')] };
    assert.equal(tools.length, 0);
    assert.deepEqual(messages.map((m) => m.role), ['assistant', 'tool', 'tool']);
    assert.match(messages[1]!.content, /信息/);
    assert.doesNotMatch(messages[1]!.content, /私有摘要/);
    assert.match(messages[2]!.content, /invalid/);
    return reply;
  });
  const states: string[] = [];
  const result = await f.core.run(runLoop, { ...f.input, maxCalls: 2, onState: (s) => states.push(s) });
  assert.equal(result.totalTokens, 10);
  assert.deepEqual(states, ['thinking', 'calling_tool', 'thinking', 'completed']);
  assert.equal(f.runs(), 1);
});

test('重复操作跳过后模型仍能完成任务', async () => {
  let id = 0;
  const f = fixture(({ messages }) => {
    if (id < 3) return { ...reply, toolCalls: [call(String(++id))] };
    assert.match(messages.at(-1)!.content, /已跳过重复请求/);
    return reply;
  });
  const answer = await f.core.run(runLoop, f.input);
  assert.equal(answer.text, '完成');
  assert.equal(f.runs(), 2);
});

test('重复调用 ID、超限批次、耗尽步数、预算和取消均停止执行', async () => {
  const f = fixture(() => ({ ...reply, toolCalls: [call('a'), call('a')] }));
  await assert.rejects(f.core.run(runLoop, f.input), /重复/);
  await assert.rejects(f.core.run(runLoop, { ...f.input, maxCalls: 1 }), LoopLimit);
  await assert.rejects(f.core.run(runLoop, { ...f.input, maxTokens: 3 }), LoopLimit);
  f.stop.abort();
  await assert.rejects(f.core.run(runLoop, f.input), /abort/i);
  assert.equal(f.runs(), 0);
  let id = 0;
  const repeat = fixture(() => ({ ...reply, toolCalls: [call(String(++id))] }));
  await assert.rejects(repeat.core.run(runLoop, repeat.input), LoopLimit);
  assert.equal(repeat.runs(), 2);
});

test('独立读逆序完成仍按调用顺序提交，写入隔开两组读取', async () => {
  const sequence: string[] = [];
  const first = Promise.withResolvers<void>();
  const read = defineTool({ id: 'demo.read', title: '读', description: '独立读',
    effects: { writes: false, network: false, independent: true },
    fields: { key: { type: 'string', maxLength: 5 } },
    async execute({ key }) {
      sequence.push('start-' + key);
      if (key === 'A') await first.promise;
      sequence.push('end-' + key);
      if (key === 'B') first.resolve();
      return { summary: key, data: key };
    } });
  const write = defineTool({ id: 'demo.save', title: '写', description: '写入是屏障',
    effects: { writes: true, network: false, independent: true }, fields: {},
    execute() { sequence.push('save'); return { summary: '写', data: 'written' }; } });
  const calls = [call('a', '{"key":"A"}'), call('b', '{"key":"B"}'),
    { ...call('w'), name: 'demo.save' }, call('c', '{"key":"C"}')];
  const f = fixture(({ messages }) => {
    if (!messages.length) return { ...reply, toolCalls: calls };
    const pairs = messages.flatMap((m) => m.role === 'tool' ? [[m.callId, JSON.parse(m.content).data]] : []);
    assert.deepEqual(pairs, [['a', 'A'], ['b', 'B'], ['w', 'written'], ['c', 'C']]);
    return reply;
  });
  const events: string[] = [];
  await f.core.run(runLoop, { ...f.input, catalog: createCatalog([read, write], () => true),
    onEvent: (e) => { if (e.result) events.push(e.callId!); } });
  assert.deepEqual(sequence, ['start-A','start-B','end-B','end-A','save','start-C','end-C']);
  assert.deepEqual(events, ['b', 'a', 'w', 'c']);
});

test('已写入后读取超时，模型再次提出相同写入时只执行一次', async () => {
  let writes = 0, requests = 0;
  const save = defineTool({ id: 'demo.save', title: '保存', description: '保存',
    effects: { writes: true, network: false }, fields: {},
    execute() { writes++; return { summary: '保存成功', data: 'ok' }; } });
  const read = defineTool({ id: 'demo.read', title: '慢读取', description: '慢读取',
    effects: { writes: false, network: false }, fields: {},
    async execute() { await new Promise((r) => setTimeout(r, 50)); return { summary: '迟到', data: 'late' }; } });
  const f = fixture(({ messages }) => {
    requests++;
    if (requests === 1) return { ...reply, toolCalls: [{ ...call('a'), name: 'demo.save' }, call('b')] };
    if (requests === 2) {
      assert.match(messages.at(-1)!.content, /超时/);
      return { ...reply, toolCalls: [{ ...call('c'), name: 'demo.save' }] };
    }
    assert.match(messages.at(-1)!.content, /重复请求/);
    return reply;
  });
  await f.core.run(runLoop, { ...f.input, catalog: createCatalog([save, read], () => true, { timeoutMs: 10 }) });
  assert.equal(writes, 1);
  assert.equal(requests, 3);
});

test('取消后不等待无响应的模型，迟到内容不再展示或启动调用', async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const f = fixture(() => reply);
  const chunks: string[] = [];
  f.core.replace(generateMessage, async (input) => {
    entered.resolve();
    await release.promise;
    input.onDelta?.('迟到');
    return { ...reply, toolCalls: [call('later')] };
  });
  const run = f.core.run(runLoop, { ...f.input, onDelta: (text) => chunks.push(text) });
  await entered.promise;
  f.stop.abort();
  await assert.rejects(run, /abort/i);
  release.resolve();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(chunks, []);
  assert.equal(f.runs(), 0);
});

test('失败即停策略不再执行后续操作，预算耗尽时停止', async () => {
  const f = fixture(() => ({ ...reply, toolCalls: [call('bad', '{'), call('later')] }));
  await assert.rejects(f.core.run(runLoop, { ...f.input, failureMode: 'stop' }), /参数/);
  assert.equal(f.runs(), 0);
  await assert.rejects(f.core.run(runLoop, { ...f.input, maxParallel: 0 }), /并发/);
  await assert.rejects(f.core.run(runLoop, { ...f.input, maxTokens: 5 }), /预算/);
});
