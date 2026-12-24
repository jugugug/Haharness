// 手动付费测试，仅使用程序生成的内容。
import assert from 'node:assert/strict';
import { Conversations } from '@haharness/chat/conversations';
import { createRuntime } from '../dist/runtime.js';
import { generateMessage } from '@haharness/model';
import { parseLocal } from '../dist/desktop/parse-local.js';
import { card, report, sheet, officeExamples } from './fixtures.mjs';

if (process.argv[2] !== '--live') throw new Error('付费测试需指定 --live');
const transport = createRuntime();
const core = createRuntime();
let requests = 0;
core.replace(generateMessage, (input) => {
  if (requests >= 8) throw new Error('达到测试请求上限');
  requests++;
  return transport.run(generateMessage, input);
});
const { docx, xlsx } = officeExamples();
const db = new Conversations(':memory:', () => core);
try {
  for (const [title, data, question, expected] of [
    ['样图.png', card(), '图卡上的英文和数字是什么？请附资料编号。', /KITE\s*839/i],
    ['库存.csv', sheet, '南区库存多少？标明行号和资料编号。', /932/],
    ['会议.docx', docx, '白桦展厅的签到处在哪？请附段落编号。', /东门/],
    ['数据.xlsx', xlsx, '销售工作表中南区 C 列的值是多少？附具体单元格地址。', /6/],
    ['记录.pdf', report(), 'South 数字是多少？最后一页有什么形状和颜色？逐项写出页码和资料编号。', /716/],
  ]) {
    const segments = await parseLocal(title, Uint8Array.from(data).buffer);
    const materials = segments.map((m) => ({ title, ...m }));
    const result = await db.ask(title, { type: 'send', question, materials }, () => {}, () => {});
    const answer = result.thread.messages.at(-1);
    console.log({ title, status: answer.status, actual: answer.context?.actual, answer: answer.content.slice(0, 300) });
    assert.equal(answer.status, 'complete', answer.error);
    assert.match(answer.content, expected);
    assert.ok(answer.context.actual);
    if (title.endsWith('docx')) assert.match(answer.content, /第\s*[2二]\s*段/);
    if (title.endsWith('xlsx')) assert.match(answer.content, /C8/i);
    if (title.endsWith('pdf')) {
      assert.match(answer.content, /绿/);
      assert.match(answer.content, /第\s*2\s*页/);
    }
    if (title.endsWith('csv')) assert.match(answer.content, /第\s*3\s*行/);
  }
} finally { console.log('模型请求总数', requests); db.close(); }
