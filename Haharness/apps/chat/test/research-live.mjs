import { Conversations } from '@haharness/chat/conversations';
import { createRuntime } from '../dist/runtime.js';
if (process.argv[2] !== '--live') throw Error('请确认本轮授权');
const transport = globalThis.fetch;
const natural = process.argv[3] === '--natural';
const limit = Number(process.argv[4] ?? (natural ? 30 : 21));
if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 100) throw Error('无效的批次上限');
const allowedEndpoints = new Set([
  'https://api.deepseek.com/chat/completions',
  'https://api.deepseek.com/v1/tools/search',
  'https://api.deepseek.com/v1/tools/fetch',
]);
let paid = 0, capped = false;
globalThis.fetch = (url, options) => {
  if (!allowedEndpoints.has(String(url))) throw Error('非测试端点: ' + url);
  if (paid >= limit) { capped = true; throw Error('请求超限'); }
  const body = options?.body ? JSON.parse(String(options.body)) : {};
  const last = Array.isArray(body.messages) ? body.messages.findLast((m) => m.tool_calls) : undefined;
  console.log('request', ++paid, String(url).replace('https://api.deepseek.com', ''),
    last?.tool_calls?.filter((t) => t.function.name === 'web_read').map((t) => t.function.arguments.slice(0, 80)) ?? '');
  return transport(url, options);
};
for (const scenario of natural ? ['approve'] : ['reject','approve','direct']) {
  const db = new Conversations(':memory:', () => createRuntime());
  const direct = scenario === 'direct';
  const question = natural ? '为松塔项目深入研究 SQLite WAL 模式下读与写如何互相影响，需要交叉核对多处公开来源和官方文档、比较失败条件。只研究这一个问题，给出带来源的简短报告。' : (direct ? '@深度研究 ' : '请申请深度研究，获批后再做。') +
    '以 https://www.sqlite.org/wal.html 为首选来源，给虚构的松塔小组查清 SQLite WAL 的读写并发限制。只检索一次，读取一条上述官方链接，记录一项发现并匹配摘要原句，附链接。未获批只给离线简答。';
  try {
    const {thread} = await db.ask('demo',{type:'send',question,thinking:direct,
      mentions:direct ? [{id:'deep_research',offset:0}] : []},thread=>{
      const run=thread.messages.at(-1).run;
      if(run?.approval) db.control('demo',run.id,{type:scenario==='approve'?'approve':'reject',ticket:run.approval.ticket});
    },()=>{});
    const a=thread.messages.at(-1);
    console.log({scenario,paid,capped,status:a.status,failure:a.run.failure,research:a.run.research,
      links:a.pages?.length,actions:a.actions?.map(i=>i.title+' '+i.summary),answer:a.content.slice(0,320)});
    console.log('run',a.run.step,'compressed',a.compressed,'citations',a.evidence?.filter(s=>s.cited).length,'reads',a.evidence?.filter(s=>s.read).length);
    const passed = a.status === 'complete' && !capped && (scenario === 'reject'
      ? !a.run.research && !a.pages?.length && a.actions?.some(i=>i.title==='申请能力授权' && i.status==='failed')
      : a.run.research && a.evidence?.some(s=>s.kind==='web' && s.read) && (natural || a.run.research.matched>0));
    if (!passed) process.exitCode = 1;
  } finally {db.close()}
}
