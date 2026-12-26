import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore } from '@haharness/hacore';
import { generateMessage, type MessageInput, type GeneratedMessage } from '@haharness/model';
import { boundedLoop, runLoop, LoopLimit } from '@haharness/loop';
import { createCatalog, defineTool } from '@haharness/ability';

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

const limits = {steps:40, calls:60, recoveries:5, duration:900000};
test('按修订重置读取防重与额度，整任务调用上限始终有效', async () => {
  let revision = 0, n = 0;
  const counts: number[] = [];
  const f = fixture(input => {
    counts.push(input.tools.length);
    n++;
    if (n===3 || n===6) revision++;
    return input.tools.length ? {...reply,toolCalls:[call(String(n))]} : reply;
  });
  await f.core.run(runLoop,{...f.input,revision:()=>revision,maxCalls:2,taskLimits:{...limits,calls:4}});
  assert.deepEqual(counts,[1,1,0,1,1,0,0]);
  assert.equal(f.runs(),4);
});

test('连续修订不能突破全局步数和恢复上限', async () => {
  let version = 0;
  const f = fixture(()=>{version++;return reply;});
  await assert.rejects(f.core.run(runLoop,{...f.input,revision:()=>version,taskLimits:{...limits,steps:4}}),/总步数/);
  assert.equal(version,4);
  let count=0;
  f.core.replace(generateMessage,()=>{
    count++;
    if (count===2) { version++; return reply; }
    return {...reply,text:''};
  });
  await assert.rejects(f.core.run(runLoop,{...f.input,recover:true,revision:()=>version,
    taskLimits:{...limits,recoveries:1}}),/未提供/);
  assert.equal(count,3);
});

test('已执行的写入不会因为修订而重复', async () => {
  let version=0, count=0, writes=0;
  const tool = defineTool({id:'demo.save',title:'保存',description:'写一次',fields:{},
    effects:{writes:true,network:false}, execute(){ writes++;return {data:true,summary:'完成'}; }});
  const f = fixture(()=>{
    count++;
    if (count===2) version++;
    return count===1 || count===3 ? {...reply,toolCalls:[{...call(String(count)),name:'demo.save'}]} : reply;
  });
  await f.core.run(runLoop,{...f.input,taskLimits:limits,revision:()=>version,catalog:createCatalog([tool],()=>true)});
  assert.equal(writes,1);
  assert.equal(count,4);
});

test('修订计时刷新且不延长任务总时限', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f = fixture(()=>reply);
  let version=0, current=new AbortController();
  const ready = [Promise.withResolvers<void>(),Promise.withResolvers<void>(),Promise.withResolvers<void>()];
  f.core.replace(generateMessage, async () => {
    ready[version]!.resolve();
    return new Promise<GeneratedMessage>(()=>{});
  });
  const result = f.core.run(runLoop,{...f.input, maxDuration:100, taskLimits:{...limits,duration:240},
    revision:()=>version,revisionSignal:()=>current.signal});
  for (let i=0;i<2;i++) {
    await ready[i]!.promise;
    t.mock.timers.tick(90);
    const old = current;
    current = new AbortController();
    version++;
    old.abort();
  }
  await ready[2]!.promise;
  t.mock.timers.tick(60);
  await assert.rejects(result,/本轮运行超时/);
});

test('暂停时补充要求也刷新修订时限，暂停不会冻结预算', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f = fixture(()=>reply);
  let version=0, current=new AbortController();
  const waiting=Promise.withResolvers<void>();
  const result=f.core.run(runLoop,{...f.input,maxDuration:100,taskLimits:limits,
    revision:()=>version,revisionSignal:()=>current.signal,checkpoint(){
      waiting.resolve();
      return new Promise<void>(()=>{});
    }});
  await waiting.promise;
  t.mock.timers.tick(90);
  const old=current;
  current=new AbortController();
  version++;
  old.abort();
  t.mock.timers.tick(20);
  assert.equal(current.signal.aborted,false);
  t.mock.timers.tick(80);
  await assert.rejects(result,/当前要求执行超时/);
});

test('等待确认期间不消耗任务或修订时钟，用户确认后继续',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=fixture(({messages})=>messages.length ? reply : {...reply,text:'',toolCalls:[call('ask')]});
  const ready=Promise.withResolvers<void>();
  const answer=Promise.withResolvers<boolean>();
  const catalog=createCatalog([defineTool({
    id:'demo.read', title:'申请', description:'测试', fields:{},effects:{network:false,writes:false},
    execute:()=>({data:'ok',summary:'完成'}),
  })],()=> 'ask',{approve:async()=>{ready.resolve();return answer.promise;}});
  const result=f.core.run(runLoop,{...f.input,catalog,maxDuration:100,taskLimits:{...limits,duration:150}});
  await ready.promise;
  t.mock.timers.tick(10000);
  answer.resolve(true);
  assert.equal((await result).text,reply.text);
});

test('projectSteps 收到当前步骤实际工具列表，收尾与总结恢复均为空数组', async () => {
  const seenTools: number[] = [];
  let turn = 0;
  const f = fixture(({ tools }) => {
    turn++;
    if (turn === 1) {
      assert.ok(tools.length > 0);
      return { ...reply, text: '', toolCalls: [call('step-1')] };
    }
    assert.equal(tools.length, 0);
    return reply;
  });
  await f.core.run(runLoop, {
    ...f.input,
    maxSteps: 2,
    projectSteps(steps, tools) {
      seenTools.push(tools.length);
      return steps;
    },
  });
  assert.deepEqual(seenTools, [1, 0]);

  // 恢复总结阶段同样传空工具列表
  const summaryTools: number[] = [];
  let sTurn = 0;
  const sf = fixture(({ messages, tools }) => {
    sTurn++;
    if (messages.some((m) => m.content.includes('以下是工具返回的参考数据'))) {
      assert.equal(tools.length, 0);
      return reply;
    }
    if (sTurn === 1) return { ...reply, text: '', toolCalls: [call('ok-1')] };
    return { ...reply, text: '', toolCalls: [{ id: '', name: 'bad.tool', arguments: '{}' }] };
  });
  await sf.core.run(runLoop, {
    ...sf.input,
    recover: true,
    maxSteps: 4,
    projectSteps(steps, tools) {
      summaryTools.push(tools.length);
      return steps;
    },
  });
  assert.deepEqual(summaryTools, [1, 1, 0]);
});

test('等待确认期间收到修订取消旧审批但不永久加入拒绝集，并动态应用扩容资源', async () => {
  let version = 0;
  let expanded = false;
  let step = 0;
  let approvalResolve: ((yes: boolean) => void) | undefined;
  const approvalEntered = Promise.withResolvers<void>();
  let executeCount = 0;
  const tool = defineTool({
    id: 'demo.read', title: '受控读取', description: '需要确认或扩容后自动允许', fields: {},
    effects: { writes: false, network: false },
    execute() { executeCount++; return { data: 'ok', summary: '完成' }; },
  });
  const catalog = createCatalog([tool], () => (expanded ? 'allow' : 'ask'), {
    dynamic: true,
    approve: async () => {
      approvalEntered.resolve();
      return new Promise<boolean>((resolve) => { approvalResolve = resolve; });
    },
  });
  const observedBudgets: number[] = [];
  const f = fixture(({ tools }) => {
    step++;
    if (step === 1) return { ...reply, text: '', toolCalls: [call('a1')] };
    if (step === 2) {
      // 修订取消了第 1 步审批后，第 2 步以相同参数再次调用不应被 refused 误拦截
      assert.ok(tools.some((t) => t.id === 'demo.read'));
      return { ...reply, text: '', toolCalls: [call('a2')] };
    }
    return reply;
  });
  const runPromise = f.core.run(runLoop, {
    ...f.input,
    catalog,
    maxCalls: 2,
    taskLimits: { steps: 10, calls: 4, recoveries: 2, duration: 60_000 },
    revision: () => version,
    resources: () => expanded ? {
      revision: { steps: 20, calls: 50, duration: 120_000 },
      task: { steps: 40, calls: 100, recoveries: 5, duration: 240_000 },
    } : undefined,
    onRequest: (_s, budget) => observedBudgets.push(budget.remainingCalls),
  });
  await approvalEntered.promise;
  // 模拟运行中用户修订：授权扩容 + 递增修订号 + 取消挂起确认
  expanded = true;
  version++;
  approvalResolve?.(false);
  const res = await runPromise;
  assert.equal(res.text, '完成');
  assert.equal(executeCount, 1);
  // 第 1 步初始额度为 2；第 2 步扩容后累计已占 1 次 call (a1)，局部剩余应刷新为 50
  assert.equal(observedBudgets[0], 2);
  assert.equal(observedBudgets[1], 50);
});

test('onSteps 在等待确认与执行期间实时暴露含占位回执的工作步骤快照，并在完成后同步真实回执', async () => {
  let step = 0;
  let approvalResolve: ((yes: boolean) => void) | undefined;
  const approvalEntered = Promise.withResolvers<void>();
  const snapshots: { len: number; roles: string[]; content?: string }[] = [];
  const tool = defineTool({
    id: 'demo.read', title: '受控读取', description: '需要确认', fields: {},
    effects: { writes: false, network: false },
    execute() { return { data: 'ok', summary: '完成' }; },
  });
  const catalog = createCatalog([tool], () => 'ask', {
    approve: async () => {
      approvalEntered.resolve();
      return new Promise<boolean>((resolve) => { approvalResolve = resolve; });
    },
  });
  const f = fixture(() => {
    step++;
    if (step === 1) return { ...reply, text: '', toolCalls: [call('c-wait')] };
    return reply;
  });
  const job = f.core.run(runLoop, {
    ...f.input,
    catalog,
    onSteps(steps) {
      const last = steps.at(-1);
      snapshots.push({
        len: steps.length,
        roles: steps.map((s) => s.role),
        ...(last && last.role === 'tool' ? { content: last.content } : {}),
      });
    },
  });
  await approvalEntered.promise;
  // 等待确认期间宿主必须已经拿到 assistant(toolCalls) + 待确认 tool 占位回执
  assert.equal(snapshots.length, 1);
  assert.deepEqual(snapshots[0]!.roles, ['assistant', 'tool']);
  assert.match(snapshots[0]!.content ?? '', /用户未确认本次操作/);
  approvalResolve?.(true);
  await job;
  // 批准执行完成后，快照更新为真实 tool 结果
  assert.equal(snapshots.length, 2);
  assert.deepEqual(snapshots[1]!.roles, ['assistant', 'tool']);
  assert.match(snapshots[1]!.content ?? '', /"status":"success"/);
});
