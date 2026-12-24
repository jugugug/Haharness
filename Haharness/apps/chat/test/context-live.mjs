// 仅向服务商发送虚构对话。利用长的模拟回复制造真实的应用预算压力。
import assert from 'node:assert/strict';
import { Conversations } from '@haharness/chat/conversations';
import { createRuntime } from '../dist/runtime.js';
import { generateMessage } from '@haharness/model';

if (process.argv[2] !== '--live') throw new Error('付费测试需指定 --live');
const transport = createRuntime();
const core = createRuntime();
let seed = true, requests = 0;
core.replace(generateMessage, (input) => {
  if (seed) return { model: 'mock', text: '模拟记录。'.repeat(4000) };
  if (requests >= 4) throw new Error('达到测试请求上限');
  requests++;
  return transport.run(generateMessage, input);
});
const db = new Conversations(':memory:', () => core);
const ask = async (question, target) => {
  const result = await db.ask('案例', target ? { type: 'edit', target, question } :
    { type: 'send', question }, () => {}, () => {});
  const answer = result.thread.messages.at(-1);
  assert.equal(answer.status, 'complete', answer.error);
  return answer;
};
try {
  let target;
  for (const [decision, expected, forbidden] of [
    ['决定只做本地版。因为场地断网。待办是导出清单。', ['本地', '断网', '导出'], '云端'],
    ['确认要做云端版。因为要多地协作。待办是同步数据。', ['云端', '协作', '同步'], '断网'],
  ]) {
    seed = true;
    target = (await ask(decision, target)).parent;
    await ask('先核对模拟记录。');
    await ask('再整理第二批模拟记录。');
    seed = false;
    const reply = await ask('我们最初确认做什么版本？为什么？还要做什么？请简短复述原话。');
    assert.ok(reply.context.excerpts.some((e) => e.source === target));
    console.log({ excerpts: reply.context.excerpts.length, used: reply.context.used,
      actual: reply.context.actual, answer: reply.content.slice(0, 200) });
    for (const term of expected) assert.ok(reply.content.includes(term), term);
    assert.ok(!reply.content.includes(forbidden));
  }
} finally { console.log('模型请求总数', requests); db.close(); }
