import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore } from '@haharness/hacore';
import { generateMessage, lookupWeb } from '@haharness/model';
import { boundedLoop, runLoop } from '@haharness/loop';
import { Conversations } from '@haharness/chat/conversations';

const noop = () => {};
const final = { text:'报告', model:'fixture' };
const mention = { id:'deep_research', offset:1 };
const request = {id:mention.id, reason:'交叉比对'};
const call = (id:number,name:string,args:object) => ({...final,text:'',toolCalls:[{id:String(id),name,arguments:JSON.stringify(args)}]});
function setup() {
  const core=createHacore();
  core.register(runLoop,boundedLoop);
  core.register(lookupWeb, () => { throw new Error('本用例未声明网页查询'); });
  const db=new Conversations(':memory:',()=>core);
  return {db,core};
}

for (const decision of ['approve','reject'] as const) test('任务内申请 '+decision+' 后动态调整授权，申请本身计费且不跨任务',async t=>{
  const {db,core}=setup();
  t.after(()=>db.close());
  const offered:string[][]=[];
  let prompts=0;
  core.register(generateMessage,({tools})=>{
    offered.push(tools.map(t=>t.id));
    return offered.length===1 ? call(1,'tools.request',request) : final;
  });
  const a=(await db.ask('task',{type:'send',question:'用@深度研究做分析'},thread=>{
    const run=thread.messages.at(-1)!.run!;
    if(run.approval) {
      prompts++;
      db.control('task',run.id,{type:decision,ticket:run.approval.ticket});
    }
  },noop)).thread.messages.at(-1)!;
  assert.equal(prompts,1);
  assert.equal(a.run?.research,undefined);
  assert.equal(a.status,'complete');
  assert.ok(offered[0]!.includes('tools.request'));
  assert.ok(!offered[0]!.includes('web.search'));
  assert.ok(!offered[1]!.includes('tools.request'));
  assert.equal(offered[1]!.includes('research.record'),decision==='approve');
  assert.equal(offered[1]!.includes('web.search'),decision==='approve');
  assert.equal(a.run!.rounds![0]!.remainingCalls,decision==='approve'?79:11);
  await db.ask('task',{type:'send',question:'下一条'},noop,noop);
  assert.ok(!offered[2]!.includes('web.search'));
});

test('校验提及、拒绝文件冲突和重放授权',async t=>{
  const {db,core}=setup();
  t.after(()=>db.close());
  const offered:boolean[]=[];
  core.register(generateMessage,({tools})=>{offered.push(tools.some(t=>t.id==='research.record'));return final;});
  const action={type:'send' as const,question:'用@深度研究做分析',mentions:[mention]};
  for(const mentions of [[{...mention,offset:0}],[{...mention,id:'bad'}],[mention,mention]])
    await assert.rejects(db.ask('a',{...action,mentions},noop,noop),/提及/);
  await assert.rejects(db.ask('a',{...action,materials:[{title:'a',text:'文件'}]},noop,noop),/移除文件/);
  const {thread}=await db.ask('a',action,noop,noop);
  assert.deepEqual(db.list()[0]!.messages[0]!.mentions,[mention]);
  await db.ask('a',{type:'regenerate',target:thread.messages[0]!.id},noop,noop);
  assert.deepEqual(offered,[true,false]);
});

test('仅匹配已读页面摘要，允许省略锚点，拒绝替换查询和伪造出处',async t=>{
  const {db,core}=setup();
  t.after(()=>db.close());
  const url='https://example.org/info';
  const quote='虚构资料的第一句摘要';
  const reads:string[]=[];
  core.replace(lookupWeb,({kind,text})=>{
    reads.push(text);
    return {...final,text:quote,pages:[{title:'公开',url:kind==='search'?url+'#1':url}]};
  });
  const steps=[
    call(1,'web.search',{text:'示例'}),
    call(2,'research.record',{url,finding:quote}),
    call(3,'web.read',{text:url+'?private=true'}),
    call(4,'web.read',{text:'w1'}),
    call(5,'research.record',{url:'w2',finding:quote}),
    call(6,'research.verify',{id:1,quote:'这句是虚构的假记录'}),
    call(7,'research.verify',{id:1,quote}),
    call(8,'research.list',{}),
    call(9,'web.read',{text:'w99'}),
    call(10,'web.read',{text:url}),
  ];
  core.register(generateMessage,()=>steps.shift()??final);
  const a=(await db.ask('task',{type:'send',question:'用@深度研究做分析',mentions:[mention]},noop,noop)).thread.messages[1]!;
  assert.equal(a.status,'complete');
  assert.deepEqual(reads,['示例',url+'#1',url]);
  assert.deepEqual(a.actions?.map(s=>s.status),['success','failed','failed','success','success','failed','success','success','failed','success']);
  assert.deepEqual(a.run?.research,{records:1,matched:1,domains:1});
  assert.equal(db.notebook().notes.length,0);
  const diagnostic=db.diagnostic(a.run!.id)!;
  assert.equal(JSON.parse(diagnostic).research.matched,1);
  assert.ok(!diagnostic.includes(quote) && !diagnostic.includes(url));
});

test('9 次之后超额整批重排，剩下的 3 次仍然可用',async t=>{
  const {db,core}=setup();
  t.after(()=>db.close());
  let step=0, searches=0;
  const url='https://example.org/';
  core.replace(lookupWeb,()=>{searches++;return {...final,pages:[{title:'资料',url}]};});
  core.register(generateMessage,input=>{
    step++;
    if(step<3) return {...final,text:'',toolCalls:Array.from({length:step===1?9:4},(_,i)=>
      call(10*step+i,'web.search',{text:'检索'+step+i}).toolCalls[0]!)};
    if(step===3) {
      assert.match(input.messages[0]!.content,/还可调用 3 次/);
      return call(31,'web.read',{text:url});
    }
    return final;
  });
  const a=(await db.ask('task',{type:'send',question:'研究',web:true},noop,noop)).thread.messages[1]!;
  assert.equal(a.status,'complete');
  assert.equal(searches,10);
  assert.equal(a.run?.recovery,undefined);
  assert.deepEqual(a.run?.excess,[{requested:4,remaining:3}]);
});

test('长研究超过普通上限，修订保留授权、已用次数和压缩前的证据',async t=>{
  const {db,core}=setup();
  t.after(()=>db.close());
  const url='https://example.org/a';
  let step=0, runId='', revision=false;
  core.replace(lookupWeb,({kind})=>({...final,text:kind==='read'?'第一份资料的原句':'长资料'.repeat(245),
    pages:[{title:'链接',url}]}));
  core.register(generateMessage,input=>{
    step++;
    if(step===1) return call(step,'web.read',{text:url});
    if(step===2) return call(step,'research.record',{url,finding:'首条待核样本'});
    if(step===17) {
      revision=true;
      db.control('task',runId,{type:'supplement',text:'只核对第一篇'});
      return final;
    }
    if(!revision)return call(step,'web.search',{text:'公开测试'+step});
    assert.match(JSON.stringify(input.messages),/首条待核样本/);
    assert.ok(input.tools.some(t=>t.id==='research.verify'));
    if(step===18) return call(step,'research.sources',{});
    if(step===19) {
      assert.match(input.messages.at(-1)!.content,/第一份资料的原句/);
      return call(step,'research.verify',{id:1,quote:'第一份资料的原句'});
    }
    return final;
  });
  const a=(await db.ask('task',{type:'send',question:'用@深度研究 '+url,mentions:[mention]},
    thread=>{runId=thread.messages.at(-1)!.run!.id;},noop)).thread.messages[1]!;
  assert.equal(a.status,'complete',a.error);
  assert.equal(a.run!.rounds!.length,2);
  assert.equal(a.run!.rounds![1]!.totalCalls,18);
  assert.equal(a.run!.research?.matched,1);
  assert.ok(a.compressed!>0);
});

test('用户在待批准时停止，不留悬挂确认也不执行工具',async t=>{
  const {db,core}=setup();
  t.after(()=>db.close());
  core.register(generateMessage,()=>call(1,'tools.request',request));
  const a=(await db.ask('task',{type:'send',question:'请深入研究'},thread=>{
    if(thread.messages.at(-1)?.run?.approval)db.stop('task');
  },noop)).thread.messages[1]!;
  assert.equal(a.status,'stopped');
  assert.equal(a.run?.approval,undefined);
  assert.equal(a.run?.research,undefined);
});

test('回答省略网页锚点时可匹配同页唯一来源，查询参数仍须一致',async t=>{
  const {db,core}=setup();
  t.after(()=>db.close());
  const url='https://example.org/guide?v=1';
  core.replace(lookupWeb,()=>({...final,pages:[{title:'示例',url:url+'#2'},{title:'其他',url:'https://example.org/guide?v=2#1'}]}));
  let n=0;
  core.register(generateMessage,()=>++n===1 ? call(n,'web.search',{text:'测试'}) :
    {...final,text:'[参考]('+url+')'});
  const a=(await db.ask('task',{type:'send',question:'检索',web:true},noop,noop)).thread.messages[1]!;
  assert.deepEqual(a.evidence?.map(s=>s.cited),[true,false]);
});

test('主动提及给予研究权限和上限，介绍或简单问答无需启动研究',async t=>{
  const {db,core}=setup();
  t.after(()=>db.close());
  const offered:string[][]=[];
  core.register(generateMessage,({tools})=>{offered.push(tools.map(t=>t.id));return {...final,text:'5'};});
  for(const selected of [true,false]) {
    const {thread}=await db.ask('demo',{type:'send',question:'问@深度研究 2+3',mentions:selected?[mention]:[]},noop,noop);
    const a=thread.messages.at(-1)!;
    assert.equal(a.status,'complete');
    assert.equal(a.run?.research,undefined);
    assert.equal(a.run!.rounds![0]!.remainingCalls,selected?80:12);
    assert.equal(a.actions?.length??0,0);
    assert.equal(offered.at(-1)!.includes('research.record'),selected);
    assert.equal(offered.at(-1)!.includes('web.search'),selected);
    assert.equal(offered.at(-1)!.includes('tools.request'),!selected);
    assert.equal(thread.messages.at(-2)?.choices?.[0]?.title,selected?'深度研究':undefined);
  }
});
