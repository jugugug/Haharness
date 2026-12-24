// 仅显式授权后运行。内存库、合成图片、本地预置的虚构问答，不启用网络工具。
import assert from 'node:assert/strict';
import { Conversations } from '@haharness/chat/conversations';
import { createRuntime } from '../dist/runtime.js';
import { generateMessage } from '@haharness/model';
import { card } from './fixtures.mjs';
import { parseDocument } from '../dist/desktop/documents.js';

if (process.argv[2] !== '--live') throw new Error('付费测试需显式指定 --live');
const core = createRuntime(), provider = createRuntime();
const db = new Conversations(':memory:', () => core);
let count = 0, seed = '', failed = 0;
const trace = [];
core.replace(generateMessage, async (input) => {
  if (seed) return { model: 'fixture', text: seed };
  if (count >= 32) throw new Error('达到请求上限');
  count++;
  const entry = { images: input.messages.flatMap((m) => m.images ?? []).length };
  trace.push(entry);
  const result = await provider.run(generateMessage, input);
  entry.calls = result.toolCalls?.map((c) => c.name);
  return result;
});
const ask = async (id, question, options = {}, steer = false) => {
  let run, changed = false;
  const answer = (await db.ask(id, { type: 'send', question, ...options },
    (t) => { run = t.messages.at(-1).run.id; }, (text) => {
      if (steer && !changed && text.trim()) {
        changed = true;
        db.control(id, run, { type: 'supplement', text: '取消之前的故事。现在只输出“北斗 735”，不要其他内容。' });
      }
    })).thread.messages.at(-1);
  if (!seed) console.log(id, answer.content.slice(0, 160), JSON.stringify(trace.splice(0)), answer.error ?? '');
  assert.equal(answer.status, 'complete', answer.error);
  if (steer) assert.equal(answer.run.applied, 1);
  return answer;
};
async function check(name, fn) {
  if (process.argv[3] && !process.argv.slice(3).includes(name)) return;
  try { await fn(); console.log('PASS', name); }
  catch (e) { failed++; console.log('FAIL', name, String(e.message).slice(0, 140)); }
  finally { seed = ''; }
}
try {
  await check('novel', async () => {
    db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });
    db.change(db.notebook().revision, { type: 'save', text: '偏好安静的工作地点' });
    seed = '《二十七秒过后》\n' + '大雾散去，旧钟楼下只剩一辆单车。'.repeat(16) + '信封里只写着：白榆 619。';
    await ask('source', '写一篇小说《二十七秒过后》');
    seed = '';
    const a = await ask('novel','搜索并阅读的关于《二十七秒过后》的记忆');
    assert.ok(a.evidence?.some((e) => e.kind === 'history' && e.read));
    const b = await ask('novel','信封里写的什么？');
    assert.match(b.content, /白榆\s*619/);
    db.change(db.notebook().revision, { type: 'options', key: 'history', value: false });
  });
  await check('image', async () => {
    const materials = (await parseDocument('card.png',card())).map((p) => ({ title:'card.png', reusable:true, ...p }));
    await ask('image', '只说底色，不要读文字。', { materials });
    const a = await ask('image', '上面写了什么？');
    assert.doesNotMatch(a.content, /上一条回答|上一轮回答|没有任何文字|之前.{0,8}说过/);
    assert.match(a.content, /KITE\s*839/i);
    assert.equal(a.reused.length, 1);
    const b = await ask('image', '请重新打开最初上传的那张图，核对字母的颜色。');
    assert.ok(b.reused?.length);
    assert.match(b.content, /白/);
  });
  for (const thinking of [false,true]) await check('steer' + Number(thinking), async () => {
    const a = await ask('steer' + Number(thinking), '请写一篇关于大海的童话，600 字。', { thinking }, true);
    assert.match(a.content.trim(), /^北斗\s*735[。.]?$/);
  });
  await check('decision', async () => {
    seed = '提案一用渡轮。提案二走山路，因为码头关闭。待办是订车。核验码 JX572。';
    const a = await ask('decision', '给我两套出行方案。');
    db.annotate('decision', a.id, { type:'decision', text:'提案二走山路，因为码头关闭。待办是订车。' });
    seed = '无关记录。'.repeat(4000);
    await ask('decision', '好的，按第二个办。');
    await ask('decision', '再核对其他材料。');
    seed = '';
    const b = await ask('decision', '请回看本会话最初的方案原文，给出核验码、当前决定、理由和待办。');
    assert.match(b.content, /JX572/);
    assert.ok(b.evidence?.some((e) => e.read));
    for (const word of ['山路','码头','车']) assert.ok(b.content.includes(word));
  });
} finally { console.log({ requests: count, failed }); db.close(); }
if (failed) process.exitCode = 1;
