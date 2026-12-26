// 只使用内存库与合成对话。故障组前八步固定，只有最后的模型总结走网络。
import assert from 'node:assert/strict';
import { Conversations } from '@haharness/chat/conversations';
import { generateMessage, ModelError } from '@haharness/model';
import { createRuntime } from '../dist/runtime.js';

if (process.argv[2] !== '--live') throw Error('需要授权后指定 --live');
const core = createRuntime(), provider = createRuntime();
const db = new Conversations(':memory:', () => core);
let calls = 0, phase = 'seed', step = 0;
core.replace(generateMessage, async input => {
  if (phase === 'seed') return { model:'fixture', text:'收到。' };
  if (phase === 'fault') {
    if (++step <= 7) return { model:'fixture', text:'', toolCalls:[{
      id:'s'+step, name:'recall.search', arguments:JSON.stringify({scope:'history', offset:5*(step-1)})
    }] };
    if (step === 8) throw new ModelError('模拟协议错误','MODEL_PROTOCOL_INVALID');
    assert.equal(input.tools.length, 0);
  }
  if (calls >= 20) throw Error('请求额度已用完');
  calls++;
  return provider.run(generateMessage, input);
});
const ask = async (id, question) => (await db.ask(id,{type:'send',question},()=>{},()=>{})).thread.messages.at(-1);
try {
  db.change(db.notebook().revision,{type:'options', key:'history', value:true});
  const topics = ['写一篇关于大海的童话','核对花灯展台','帮我订山路出行计划','记录蓝莓种植方案'];
  for (let i=1; i<=40; i++) await ask('src'+i%4,topics[i%4]+' 样例'+i);
  for (phase of ['normal','fault']) {
    const a = await ask(phase,'你来看一下我以前都给你发过哪些消息');
    console.log(phase,a.status,a.actions?.map(x=>x.summary),a.content.slice(0,650),a.error);
    assert.equal(a.status,'complete');
    assert.ok(a.evidence?.length);
    assert.match(a.content,/花灯|蓝莓|童话|山路/);
    if (phase === 'normal') db.remove(phase);
    if (phase === 'fault') {
      assert.equal(a.evidence.length,35);
      assert.match(a.content,/35|三十五/);
      assert.match(a.content,/未|部分|剩余|尚|还有|不完整|不能|只覆盖|不代表/);
      assert.doesNotMatch(a.content,/没有更多|没有后续|全部看完|已读完全部|无下一页/);
      assert.equal(a.run.recovery,'summary');
      assert.equal(step,9);
    }
  }
} finally { console.log({calls}); db.close(); }
