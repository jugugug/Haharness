import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore } from '@haharness/hacore';
import { generateMessage, generateText, ModelError, createDeepSeekMessages } from '@haharness/model';
import { boundedLoop, runLoop } from '@haharness/loop';
import { Conversations } from '@haharness/chat/conversations';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const noop = () => {};
const final = { model: 'fixture', text: '完成' };
const call = (id: number, name: string, args = {}) => ({ ...final, text: '',
  toolCalls: [{ id: String(id), name, arguments: JSON.stringify(args) }] });

async function setup(path = ':memory:', size = 2) {
  const core = createHacore();
  const db = new Conversations(path, () => core);
  const ask = (question: string, id = 'task') => db.ask(id, { type: 'send', question }, noop, noop);
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });
  core.register(generateText, () => final);
  for (let i = 0; i < size; i++) await ask('虚构蓝莓' + i, 'source');
  core.register(runLoop, boundedLoop);
  return { db, core, ask };
}

test('七页不同来源后 DSML 误入正文，额外一次无工具总结保留 35 个候选', async t => {
  const { core, db, ask } = await setup(':memory:', 40);
  t.after(() => db.close());
  core.register(generateMessage, createDeepSeekMessages({ apiKey: 'fixture' }));
  let n = 0;
  const requests: any[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    requests.push(JSON.parse(String(options.body)));
    n++;
    const delta = n <= 7 ? { tool_calls: [{ index: 0, id: 'c' + n, type: 'function',
      function: { name: 'recall_search', arguments: JSON.stringify({ scope:'history', offset: 5 * (n-1) }) } }] }
      : { content: n === 8 ? '<｜｜DSML' : '已整理候选' };
    return new Response('data: ' + JSON.stringify({ model:'fixture', choices:[{delta,
      finish_reason:n <= 7 ? 'tool_calls' : 'stop'}] }) + '\n\ndata: [DONE]\n\n');
  });
  const a = (await ask('发过哪些消息')).thread.messages[1]!;
  assert.equal(a.content, '已整理候选');
  assert.equal(n, 9);
  assert.equal(a.evidence?.length, 35);
  assert.equal(a.actions?.length, 7);
  assert.equal(a.run?.recovery, 'summary');
  assert.equal(requests[7].tools, undefined);
  assert.equal(requests[8].tools, undefined);
  assert.match(JSON.stringify(requests[8]), /虚构蓝莓/);
  assert.match(JSON.stringify(requests[8]),/hasMore/);
  assert.doesNotMatch(requests[8].messages.at(-1).content,/nextOffset/);
  assert.match(JSON.stringify(requests[8]), /35 条去重候选.*仍有下一页/);
  assert.doesNotMatch(JSON.stringify(requests[8]), /tool_calls|DSML/);
  assert.doesNotMatch(JSON.stringify(requests[6]), /连续检索未新增/);
  assert.doesNotMatch(JSON.stringify(a.run?.trace), /蓝莓|DSML/);
});

test('总结再次失败，重启后按引用恢复，诊断脱敏并随会话删除', async t => {
  const dir = mkdtempSync(join(tmpdir(),'recovery-'));
  const path = join(dir,'test.sqlite');
  const { core, db, ask } = await setup(path);
  t.after(() => { db.close(); rmSync(dir,{ recursive:true, force:true }); });
  let n = 0;
  core.register(generateMessage, () => {
    if (++n === 1) return call(1,'history.list',{role:'user'});
    throw new ModelError('异常','MODEL_PROTOCOL_INVALID');
  });
  const first = (await ask('回顾')).thread;
  assert.equal(n,3);
  assert.equal(first.messages[1]!.status,'error');
  db.close();
  const next = new Conversations(path,()=>core);
  const sql = new DatabaseSync(path);
  try {
    const payload = String(sql.prepare("SELECT payload FROM run_trace WHERE scope='task'").get()?.payload);
    assert.match(payload,/MODEL_PROTOCOL_INVALID/);
    assert.equal(next.diagnostic(first.messages[1]!.run!.id),payload);
    assert.doesNotMatch(payload,/蓝莓|回顾/);
    let prompt = '';
    core.replace(generateMessage, input => { prompt = JSON.stringify(input.messages); return final; });
    await next.ask('task',{type:'resume',target:first.messages[0]!.id},noop,noop);
    assert.match(prompt,/虚构蓝莓/);
    next.remove('task');
    assert.equal(sql.prepare("SELECT payload FROM run_trace WHERE scope='task'").get(),undefined);
  } finally { sql.close(); next.close(); }
});

test('撤销历史授权后拒绝恢复，模型没有收到之前的摘录', async t => {
  const { core, db, ask } = await setup();
  t.after(() => db.close());
  let n = 0;
  core.register(generateMessage, () => {
    if (++n === 1) return call(1,'history.list');
    throw new Error('中断');
  });
  const thread = (await ask('以前')).thread;
  db.change(db.notebook().revision,{ type:'options',key:'history',value:false });
  await assert.rejects(db.ask('task',{type:'resume',target:thread.messages[0]!.id},noop,noop), /授权/);
  assert.equal(n,2);
});

test('恢复时停止不再自动请求', async t => {
  const { core, db, ask } = await setup();
  t.after(() => db.close());
  let n = 0;
  core.register(generateMessage, () => {
    if (++n === 1) return { ...final, text:'' };
    db.stop('task');
    return final;
  });
  const a = (await ask('停止')).thread.messages[1]!;
  assert.equal(n,2);
  assert.equal(a.status,'stopped');
  assert.equal(a.content,'');
});

test('概览按问答计数，可分页、按会话和角色浏览，重复查询提醒收敛', async t => {
  const { core, db, ask } = await setup();
  t.after(() => db.close());
  let n = 0;
  const bodies: string[] = [];
  core.register(generateMessage, input => {
    bodies.push(JSON.stringify(input.messages));
    switch (++n) {
      case 1: return call(n,'recall.overview');
      case 2: return call(n,'history.list',{role:'user',limit:1});
      case 3: return call(n,'history.list',{role:'user',session:'s1',limit:1});
      case 4: return call(n,'history.list',{role:'user',session:'s1',order:'desc',limit:1});
      case 5: return call(n,'history.list',{role:'assistant',offset:1});
      default: return final;
    }
  });
  await ask('回顾');
  assert.match(bodies[1]!, /userMessages.*2/);
  assert.match(bodies[2]!, /蓝莓/);
  assert.doesNotMatch(bodies[2]!, /完成"}/);
  assert.match(bodies[4]!, /连续检索未新增/);
  assert.match(bodies[5]!, /excerpt.{1,9}完成/);
});

test('完成一次写入后断线，恢复不重复写入', async t => {
  const { core, db, ask } = await setup();
  t.after(() => db.close());
  let n = 0;
  core.register(generateMessage, input => {
    if (++n === 1) return call(n,'memory.save',{text:'以后叫我蓝莓',category:'nickname'});
    if (n === 2) throw new ModelError('断线','MODEL_NETWORK');
    assert.ok(!input.tools.some(t => /save|update|forget/.test(t.id)));
    return final;
  });
  const a = (await ask('请记住以后叫我蓝莓')).thread.messages[1]!;
  assert.equal(a.status,'complete');
  assert.equal(a.memoryChanges?.length,1);
  assert.equal(db.notebook().notes.length,1);
});

test('超额批次整体拦截，允许重排，重复超额只总结', async t => {
  const { core, db, ask } = await setup();
  t.after(() => db.close());
  let n = 0;
  core.register(generateMessage, input => {
    if (++n === 2) {
      assert.match(input.messages[0]!.content,/13 项全部未执行/);
      assert.ok(input.tools.length);
    }
    if (n <= 2) return { ...final, toolCalls: Array.from({ length:13 }, (_, i) =>
      call(i,'history.list').toolCalls[0]!) };
    assert.equal(input.tools.length,0);
    return final;
  });
  const a = (await ask('所有会话')).thread.messages[1]!;
  assert.equal(n,3);
  assert.equal(a.run?.excess?.length,2);
  assert.equal(a.status,'complete');
  assert.equal(a.actions,undefined);
  assert.equal(a.run?.recovery,undefined);
});

test('复用片段被撤销后无法从旧任务恢复', async t => {
  const { core, db, ask } = await setup();
  t.after(() => db.close());
  let n = 0;
  core.register(generateMessage, () => {
    if (++n === 1) return final;
    if (n === 2) return call(n,'history.list');
    throw new Error('中断');
  });
  const q = await db.ask('task',{type:'send',question:'读这份文件',
    materials:[{title:'a.txt',text:'私人材料',reusable:true}]},noop,noop);
  const thread = (await ask('追问')).thread;
  assert.equal(thread.messages[3]!.reused?.length,1);
  db.annotate('task',q.thread.messages[0]!.id,{type:'reuse',index:0,enabled:false});
  await assert.rejects(db.ask('task',{type:'resume',target:thread.messages[2]!.id},noop,noop),/授权/);
  assert.equal(n,3);
});

test('连续空回复最多两次，限流、认证错误不再重试', async t => {
  const { core, db, ask } = await setup();
  t.after(() => db.close());
  let n = 0;
  core.register(generateMessage, () => {
    n++;
    if (n <= 2) return { ...final, text:' ' };
    throw new ModelError('服务不可用', n === 3 ? 'MODEL_RATE_LIMIT' : 'MODEL_AUTH');
  });
  for (const code of ['MODEL_EMPTY','MODEL_RATE_LIMIT','MODEL_AUTH']) {
    const reply = (await ask('重试边界',code)).thread.messages[1]!;
    assert.equal(reply.run?.failure,code);
    assert.equal(reply.status,'error');
  }
  assert.equal(n,4);
});

for (const thinking of [false,true]) for (const interrupted of [8,9]) {
  test('在第 ' + interrupted + ' 步补充要求后再次调用工具和恢复，thinking=' + thinking, async t => {
    const { core, db } = await setup(':memory:',60);
    t.after(() => db.close());
    let step = 0, run = '';
    const requests: { tools: number; text: string }[] = [];
    core.register(generateMessage, input => {
      const text = JSON.stringify(input.messages);
      requests.push({ tools:input.tools.length, text });
      step++;
      if (step <= 7) return step === 1 ? call(step,'recall.overview') :
        call(step,'recall.search',{scope:'history',offset:(step-2)*10,limit:10});
      if (step === interrupted) {
        db.control('task',run,{type:'supplement',text:'只看虚构蓝莓'});
        db.control('task',run,{type:'supplement',text:'再核对原文'});
        input.onDelta?.('过期正文');
        return { ...final, text:'过时' };
      }
      if (step === interrupted+1) return call(step,'recall.read',{ref:'r1'});
      if (step === interrupted+3) return final;
      throw new ModelError('格式','MODEL_PROTOCOL_INVALID');
    });
    const a = (await db.ask('task',{type:'send',question:'回顾全部消息',thinking},
      thread => { run = thread.messages.at(-1)!.run!.id; },noop)).thread.messages.at(-1)!;
    assert.equal(a.content,'完成',a.error);
    assert.equal(requests[interrupted-1]!.tools,0);
    assert.ok(requests[interrupted]!.tools);
    assert.match(requests[interrupted]!.text,/只看虚构蓝莓.*再核对原文/);
    assert.doesNotMatch(requests[interrupted]!.text,/过期正文|最后一步/);
    assert.equal(a.evidence?.length,60);
    assert.ok(a.evidence?.some(x=>x.read));
    assert.equal(a.run?.applied,2);
    assert.deepEqual(a.run?.rounds?.map(b=>[b.step,b.calls,b.recovery]),
      [[interrupted,7,interrupted===9?'summary':undefined],[3,1,'summary']]);
    const payload = JSON.parse(db.diagnostic(run)!);
    assert.equal(payload.rounds.length,2);
    assert.ok(payload.trace.some((e:{code:string})=>e.code==='REVISED'));
    assert.doesNotMatch(JSON.stringify(payload),/蓝莓/);
  });
}
