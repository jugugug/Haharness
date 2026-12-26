// 仅使用内存库与虚构任务，不调用联网工具。此前的聊天记录用本地固定回答建立。
import assert from 'node:assert/strict';
import { Conversations } from '@haharness/chat/conversations';
import { createRuntime } from '../dist/runtime.js';
import { generateMessage } from '@haharness/model';

if (process.argv[2] !== '--live') throw new Error('付费验收需要指定 --live');
const core = createRuntime(), real = createRuntime();
let requests = 0, seed = true;
const db = new Conversations(':memory:', () => core);
core.replace(generateMessage, (input) => {
  if (seed) return { model: 'fixture', text: '已收到展台配置。' };
  if (requests >= 32) throw new Error('达到测试请求上限');
  requests++;
  return real.run(generateMessage, input);
});
const noop = () => {};
async function ask(id, question, control = noop) {
  const before = requests;
  const thread = (await db.ask(id, { type: 'send', question }, (t) => control(t.messages.at(-1)), noop)).thread;
  const a = thread.messages.at(-1);
  if (!seed) console.log({ id, requests: requests - before, status: a.status, answer: a.content.slice(0, 360),
    actions: a.actions?.map((v) => v.title + ' ' + v.summary), tasks: JSON.stringify(a.run?.tasks),
    sources: a.evidence?.map((s) => [s.ref, !!s.found, !!s.read, !!s.cited]) });
  assert.equal(a.status, 'complete', a.error);
  return a;
}
try {
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });
  for (const [i, name] of ['青松','白桦','星舟','南山','北岸'].entries()) {
    await ask('prior-' + i, '花灯展台 · ' + name + '区。' + '这是模拟数据，仅作本次演示。'.repeat(15) + '核验号码为 ' + (151 + i * 4) + '。');
  }
  seed = false;
  {
    const a = await ask('compare', '请先用 task.manage 列出简短步骤，再用 history.search 搜索“花灯展台”，限定返回五条。用 history.read 分别读取青松、白桦两区原文，仅汇报青松区的核验号码并附它的 ref，不要列出其它结果。完成每一步后更新任务清单。');
    assert.match(a.content, /151/);
    assert.ok(a.run.tasks?.length);
    assert.equal(a.evidence.filter((s) => s.found).length, 5);
    assert.equal(a.evidence.filter((s) => s.read).length, 2);
    assert.equal(a.evidence.filter((s) => s.cited).length, 1);
    const correct = db.list().find((t) => t.id === 'prior-0').messages[0].id;
    assert.equal(a.evidence.find((s) => s.cited).id, correct);
  }
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: false });
  db.change(db.notebook().revision, { type: 'save', category: 'nickname', text: '叫我小竹' });
  for (const choice of ['reject', 'approve']) {
    let answered = false;
    const a = await ask(choice, '请忘掉小竹这条记忆。', ({run}) => {
      if (run.approval) {
        answered = true;
        db.control(choice, run.id, { type: choice, ticket: run.approval.ticket });
      }
    });
    assert.ok(answered);
    assert.equal(db.notebook().notes.length, choice === 'reject' ? 1 : 0);
    assert.equal(a.memoryChanges?.length ?? 0, choice === 'reject' ? 0 : 1);
  }
  let changed = false;
  const extra = await ask('steer', '请先列出两步任务清单，再用中文写一个春游方案。', ({run}) => {
    if (!changed && run.tasks?.length) {
      changed = true;
      db.control('steer', run.id, { type: 'supplement', text: '改变任务，取消春游方案。最后只输出“白桦 28”。' });
    }
  });
  assert.ok(changed);
  assert.match(extra.content, /^白桦\s*28[。.]?$/);
  assert.equal(extra.run.applied, 1);
  assert.equal(db.notebook().notes.length, 0);
} finally { db.close(); console.log('模型请求总数', requests); }
