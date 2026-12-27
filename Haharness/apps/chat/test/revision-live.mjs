// 仅隔离的虚构消息。旧请求用固定 SSE 驱动真实适配器，保留思考协议的配对关系。
import assert from 'node:assert/strict';
import { assemble } from '@haharness/hacore';
import { chatSources, Conversations } from '@haharness/chat/conversations';
import { createRuntime, runtimeSource } from '../dist/runtime.js';

if (process.argv[2] !== '--live') throw Error('请确认授权后使用 --live');
const natural = process.argv.includes('--natural');
const assembled = process.argv.includes('--assembled');
const transport = globalThis.fetch;
let paid = 0, failed = 0;
for (const thinking of [false,true]) for (const interrupt of natural ? [0] : [8,9]) {
  // 桌面入口共享同一次装配的目录和计数器，旧宿主仍可单独复验。
  const runtime = assembled ? assemble([runtimeSource, ...chatSources]) : undefined;
  const db = new Conversations(':memory:', () => runtime ?? createRuntime());
  let seed = true, revised = false, step = 0, run;
  const calls = [];
  function supplement() {
    revised = true;
    db.control('task', run, { type:'supplement',
      text:'不用全部总结了，只找与 Haharness 开发有关的内容。请核对原文，告诉我文末的验收代号。' });
  }
  globalThis.fetch = async (url, options) => {
    const input = JSON.parse(options.body);
    if (revised || (natural && !seed)) {
      if (paid >= 40 || url !== 'https://api.deepseek.com/chat/completions') throw Error('请求超限');
      paid++;
      if (revised) calls.push(input.tools?.length ?? 0);
      return transport(url, options);
    }
    const response = delta => new Response('data: ' + JSON.stringify({ model:'fixture',
      choices:[{delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}] }) + '\n\ndata: [DONE]\n\n');
    if (seed) return response({content:'收到。'});
    step++;
    if (step <= 7) return response({reasoning_content:'核查资料',tool_calls:[{
      index:0,id:'s'+step,type:'function',function:{name:step===1?'recall_overview':'recall_search',
        arguments:step===1?'{}':JSON.stringify({scope:'history',limit:10,offset:(step-2)*10})}
    }]});
    if (step === interrupt) {
      assert.equal(input.tools,undefined);
      supplement();
      return response({content:'过时的回答'});
    }
    return response({content:'<｜｜DSML'});
  };
  try {
    db.change(db.notebook().revision,{type:'options',key:'history',value:true});
    const ask = async (id,question) => (await db.ask(id,{type:'send',question,thinking},
      t=>{ run=t.messages.at(-1).run.id; },text=>{
        if (!seed && natural && !revised && text.trim()) supplement();
      })).thread.messages.at(-1);
    for (let i=0;i<60;i++) await ask('group'+i%31,i===37 ?
      'Haharness 开发记录。'+'讨论会话管理与工具恢复。'.repeat(17)+'验收代号：月桐 832。' : '展台设计记录 '+i);
    seed = false;
    const a = await ask('task','浏览我以前的所有对话，详细总结每个主题。');
    console.log({thinking,interrupt,calls,rounds:a.run.rounds?.map(x=>[x.step,x.calls]),text:a.content.slice(0,170),error:a.error});
    assert.ok(calls[0]>0);
    assert.equal(a.run.applied,1);
    assert.equal(a.status,'complete');
    assert.ok(a.evidence?.some(x=>x.read));
    assert.match(a.content,/月桐\s*832/);
    assert.doesNotMatch(a.content,/过时的回答/);
  } catch(e) { failed++; console.log(String(e).slice(0,150)); }
  finally { globalThis.fetch = transport; db.close(); }
}
console.log({assembled,natural,paid,failed});
if(failed) process.exitCode=1;
