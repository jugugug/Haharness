// 可选付费验证。仅使用虚构文本和内存数据库。每轮有独立的工具执行上限。
import assert from 'node:assert/strict';
import { Conversations } from '@haharness/chat/conversations';
import { createRuntime } from '../dist/runtime.js';
import { generateMessage } from '@haharness/model';

if (process.argv[2] !== '--live') throw new Error('真实模型测试需明确指定 --live');
const transport = createRuntime();
const core = createRuntime();
let requests = 0;
core.replace(generateMessage, (input) => {
  if (requests >= 8) throw new Error('达到测试请求上限');
  requests++;
  return transport.run(generateMessage, input);
});
const db = new Conversations(':memory:', () => core);
try {
  db.change(db.notebook().revision, { type: 'save', text: '白桦展览项目代号是云帆', category: 'project' });
  for (const [thinking, question, expected] of [
    [false, '只回答 3 加 4 的数字结果。', '7'],
    [true, '请先搜索白桦展览的个人记忆，再用返回的引用阅读原文，最后告诉我项目代号。', '云帆'],
    [true, '只回答 17 乘 23 的数字结果。', '391'],
  ]) {
    const before = requests;
    const result = await db.ask('probe', { type: 'send', question, thinking }, () => {}, () => {});
    const answer = result.thread.messages.at(-1);
    console.log({ answer: answer.content.slice(0, 200), thinking, confirmed: !!answer.thinkingConfirmed, status: answer.status,
      actions: answer.actions?.map((x) => x.title), requests: requests - before, totalTokens: answer.totalTokens });
    assert.equal(answer.status, 'complete', answer.error);
    assert.ok(answer.content.includes(expected));
    if (expected === '云帆') assert.ok(answer.actions?.some((x) => x.status === 'success'));
    if (thinking) assert.ok(answer.thinkingConfirmed);
  }
} finally { console.log('模型请求总数', requests); db.close(); }
