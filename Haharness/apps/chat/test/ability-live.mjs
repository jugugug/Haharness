import { Conversations } from '@haharness/chat/conversations';
import { createRuntime } from '../dist/runtime.js';
if (process.argv[2] !== '--live') throw Error('需本轮明确授权');
const transport = globalThis.fetch;
let attempts = 0;
globalThis.fetch = (url,options) => {
  if (url !== 'https://api.deepseek.com/chat/completions' || attempts >= 24) throw Error('超出授权');
  console.log('request',++attempts);
  return transport(url,options);
};
for(const thinking of [false,true]) {
  for(const text of ['@深度研究 2+3 等于几？','@深度研究 你是什么？','请介绍一下 @深度研究 能做什么，不要执行。','解释字符串“@深度研究”的含义，不要查资料。']) {
    const db=new Conversations(':memory:',()=>createRuntime());
    try {
      const mentions = text.startsWith('解释')?[]:[{id:'deep_research',offset:text.indexOf('@')}];
      const {thread}=await db.ask('example',{type:'send',question:text,mentions,thinking},thread=>{
        const run=thread.messages.at(-1).run;
        if (run?.approval) db.control('example',run.id,{type:'reject',ticket:run.approval.ticket});
      },()=>{});
      const a=thread.messages.at(-1);
      console.log(thinking,text,a.status,a.actions?.map(i=>i.title),a.content.slice(0,105));
      if(a.status!=='complete'||a.actions?.length||a.run.research||!a.content.trim()||
          text.includes('2+3')&&!/[5五]/.test(a.content)||
          mentions.length&&/(?:已|这次|现在)(?:经)?(?:启用|切换|进入|开启).{0,12}模式/.test(a.content)||
          text.includes('请介绍')&&!/研究|查证|联网/.test(a.content))process.exitCode=1;
    } finally {db.close()}
  }
}
