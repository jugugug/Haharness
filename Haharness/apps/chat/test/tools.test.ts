import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore } from '@haharness/hacore';
import { generateMessage, generateText, lookupWeb } from '@haharness/model';
import { boundedLoop, runLoop } from '@haharness/loop';
import { Conversations } from '@haharness/chat/conversations';

test('跨多步检索记忆、历史、网页并阅读，保留来源和一条最终回答', async (t) => {
  const core = createHacore();
  const db = new Conversations(':memory:', () => core);
  t.after(() => db.close());
  const ask = (id: string, question: string, web = false) =>
    db.ask(id, { type: 'send', question, web }, () => {}, () => {});
  const final = { text: '已完成', model: 'test', totalTokens: 2 };
  core.register(generateText, () => final);
  await ask('a', '青舟的引擎是墨竹');
  db.change(db.notebook().revision, { type: 'save', text: '青舟偏好白色' });
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });
  core.register(runLoop, boundedLoop);
  const urls: string[] = [];
  core.register(lookupWeb, ({ text }) => {
    urls.push(text);
    return { ...final, pages: [{ url: 'https://example.org/', title: '参考' }] };
  });
  const requests: string[][] = [];
  const feedback: string[] = [];
  core.register(generateMessage, ({ messages, tools, onDelta }) => {
    requests.push(tools.map((d) => d.id));
    const results = messages.filter((m) => m.role === 'tool');
    const name = ['memory.search', 'memory.read', 'history.list', 'history.search', 'history.read',
      'web.search', 'web.read'][results.length];
    if (requests.length > 8 || !name) {
      feedback.push(...results.map((r) => r.content));
      return final;
    }
    onDelta?.('中间文本');
    const args = [{ query: '青舟' }, { ref: 'r1' }, {}, { query: '青舟' }, { ref: 'r2' },
      { text: '公开项目' }, { text: 'https://example.org/' }][results.length];
    return { ...final, text: '', toolCalls: [{ name, id: name, arguments: JSON.stringify(args) }] };
  });
  const answer = (await ask('b', '查阅项目资料', true)).thread.messages.at(-1)!;
  assert.equal(answer.status, 'complete', answer.error);
  assert.equal(answer.content, final.text);
  assert.equal(answer.actions?.length, 7);
  assert.equal(answer.references?.[0]?.thread, 'a');
  assert.equal(answer.usedNotes?.length, 1);
  assert.deepEqual(urls, ['公开项目', 'https://example.org/']);
  assert.equal(answer.pages?.length, 1);
  assert.equal(answer.totalTokens, 20);
  assert.match(feedback[1]!, /偏好白色/);
  assert.match(feedback[4]!, /墨竹/);
  assert.equal(db.list().find((x) => x.id === 'b')?.messages.length, 2);
  await ask('b', '下一题');
  assert.ok(!requests.at(-1)!.some((s) => s.startsWith('web.')));
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: false });
  await ask('c', '普通问题');
  assert.deepEqual(requests.at(-1), ['memory.search', 'memory.read', 'memory.update_about', 'memory.save', 'memory.update', 'memory.forget', 'recall.search', 'recall.read', 'task.manage', 'tools.request', 'agent.find']);
});

test('无本轮来源的链接和伪造的记忆引用不会触发读取，动态关闭设置阻止旧权限继续工作', async (t) => {
  const core = createHacore();
  const db = new Conversations(':memory:', () => core);
  t.after(() => db.close());
  core.register(runLoop, boundedLoop);
  let calls = 0;
  let results = '';
  core.register(lookupWeb, () => { calls++; throw new Error(); });
  core.register(generateMessage, ({ messages }) => {
    const last = messages.at(-1)!;
    if (last.role === 'tool') {
      results = JSON.stringify(messages.slice(-2));
      return { text: '结束', model: 'test' };
    }
    if (last.content.includes('关闭')) db.change(db.notebook().revision, { type: 'options', key: 'enabled', value: false });
    return { text: '', model: 'test', toolCalls: [
      { name: 'web.read', id: '1', arguments: '{"text":"https://example.net/"}' },
      { name: 'memory.read', id: '2', arguments: '{"ref":"r1"}' }] };
  });
  const ask = (question: string) => db.ask('c', { type: 'send', question, web: true }, () => {}, () => {});
  await ask('测试');
  assert.match(results, /denied/);
  assert.match(results, /failed/);
  const after = await ask('关闭');
  assert.equal(after.thread.messages.at(-1)?.status, 'error');
  assert.equal(calls, 0);
});

test('任务补充中止旧批次的后续写入，新模型请求包含最新要求且不自动扩权', async (t) => {
  const core = createHacore();
  const db = new Conversations(':memory:', () => core);
  t.after(() => db.close());
  core.register(runLoop, boundedLoop);
  let requests = 0;
  core.register(generateMessage, ({ messages, tools }) => {
    requests++;
    if (requests === 1) return { text: '', model: 'test', toolCalls: [
      { name: 'task.manage', id: 'a', arguments: JSON.stringify({ action: 'create', title: '记录称呼', steps: '核对|保存' }) },
      { name: 'memory.save', id: 'b', arguments: JSON.stringify({ text: '叫我青禾', category: 'nickname' }) },
    ] };
    assert.match(messages[1]!.content, /不要保存/);
    assert.match(messages.at(-1)!.content, /要求已变化/);
    assert.match(messages.at(-2)!.content, /旧清单回执已过期/);
    assert.ok(!tools.some((d) => d.id === 'memory.save' || d.id.startsWith('web.')));
    return { text: '不保存', model: 'test' };
  });
  let changed = false;
  const result = await db.ask('a', { type: 'send', question: '请记住叫我青禾' }, (thread) => {
    const run = thread.messages.at(-1)!.run!;
    if (!changed && run.tasks?.length) {
      changed = true;
      db.control('a', run.id, { type: 'supplement', text: '不要保存，仅在这里叫我青禾' });
    }
  }, () => {});
  assert.equal(requests, 2);
  const answer = result.thread.messages.at(-1)!;
  assert.equal(answer.content, '不保存');
  assert.equal(answer.run!.applied, 1);
  assert.equal(db.notebook().notes.length, 0);
  assert.equal(answer.privateTurn, true);
  assert.throws(() => db.control('a', answer.run!.id, { type: 'resume' }));
});

test('用户拒绝后保留记忆，旧票据或其它会话不能授权，停止等待也不执行', async (t) => {
  const core = createHacore();
  const db = new Conversations(':memory:', () => core);
  t.after(() => db.close());
  db.change(db.notebook().revision, { type: 'save', text: '叫我小竹', category: 'nickname' });
  core.register(runLoop, boundedLoop);
  core.register(generateMessage, ({ messages }) => {
    const count = messages.filter((m) => m.role === 'tool').length;
    const final = { model: 'fixture', text: '未删除' };
    if (count === 2) return final;
    return { ...final, text: '', toolCalls: [count === 0 ?
      { id: 's', name: 'memory.search', arguments: '{}' } :
      { id: 'f', name: 'memory.forget', arguments: '{"ref":"r1"}' }] };
  });
  for (const id of ['reject', 'cancel', 'approve']) {
    let pending = false;
    const result = await db.ask(id, { type: 'send', question: '请忘掉小竹这条记忆' }, (thread) => {
      const run = thread.messages.at(-1)!.run!;
      if (!run.approval || pending) return;
      pending = true;
      const ticket = run.approval.ticket;
      assert.throws(() => db.control('other', run.id, { type: 'approve', ticket }));
      assert.throws(() => db.control(id, 'old', { type: 'approve', ticket }));
      assert.throws(() => db.control(id, run.id, { type: 'approve', ticket: 'old' }));
      if (id === 'cancel') db.stop(id);
      else db.control(id, run.id, { type: id === 'approve' ? 'approve' : 'reject', ticket });
    }, () => {});
    assert.ok(pending);
    const answer = result.thread.messages.at(-1)!;
    assert.equal(answer.status, id === 'cancel' ? 'stopped' : 'complete');
    assert.equal(answer.run?.approval, undefined);
    assert.equal(db.notebook().notes.length, id === 'approve' ? 0 : 1);
  }
});

test('成功写入后模型失败，手动重试保留操作回执且不再提供写权限', async (t) => {
  const core = createHacore();
  const db = new Conversations(':memory:', () => core);
  t.after(() => db.close());
  core.register(runLoop, boundedLoop);
  let count = 0;
  core.register(generateMessage, ({ tools }) => {
    count++;
    if (count === 1) return { model: 'mock', text: '', toolCalls: [
      { id: 'write', name: 'memory.save', arguments: '{"text":"叫我小竹","category":"nickname"}' }] };
    if (count === 2) throw new Error('模拟断线');
    assert.ok(!tools.some((d) => /save|update|forget/.test(d.id)));
    return { model: 'mock', text: '小竹' };
  });
  const noop = () => {};
  const first = await db.ask('retry', { type: 'send', question: '请记住叫我小竹' }, noop, noop);
  assert.equal(first.thread.messages[1]!.status, 'error');
  const revision = db.notebook().revision;
  const next = await db.ask('retry', { type: 'retry', target: first.thread.messages[0]!.id }, noop, noop);
  assert.equal(next.thread.messages[1]!.content, '小竹');
  assert.equal(db.notebook().revision, revision);
  assert.equal(db.notebook().notes.length, 1);
  assert.equal(next.thread.messages[1]!.actions?.filter((a) => a.committed).length, 1);
});

test('只搜索没有引用时，候选不记为已读，代码和未签发编号不算引用', async (t) => {
  const core = createHacore();
  const db = new Conversations(':memory:', () => core);
  t.after(() => db.close());
  db.change(db.notebook().revision, { type: 'save', text: '展位在南区', section: 'memory' });
  core.register(runLoop, boundedLoop);
  core.register(generateMessage, ({ messages }) => messages.at(-1)?.role === 'tool'
    ? { model: 'mock', text: '编号示例 `【r1】` 以及【r99】' }
    : { model: 'mock', text: '', toolCalls: [{ id: 'search', name: 'memory.search', arguments: '{}' }] });
  const result = await db.ask('e', { type: 'send', question: '有哪些记录' }, () => {}, () => {});
  const sources = result.thread.messages.at(-1)!.evidence!;
  assert.equal(sources.length, 1);
  assert.ok(sources[0]!.found && !sources[0]!.read && !sources[0]!.cited);
});

for (const thinking of [false, true]) test('正文输出中修订即时打断推理并屏蔽迟到错误 ' + thinking, async (t) => {
  const core = createHacore(), db = new Conversations(':memory:', () => core);
  t.after(() => db.close());
  core.register(runLoop, boundedLoop);
  let requests = 0, run = '', aborted = false;
  const arrived = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  core.register(generateMessage, async ({ onDelta, messages, signal, onThinking }) => {
    if (++requests === 1) {
      onThinking?.();
      onDelta?.('旧正文');
      signal!.addEventListener('abort', () => { aborted = true; });
      arrived.resolve();
      await release.promise;
      onDelta?.('迟到');
      throw new Error('旧请求失败');
    }
    assert.match(messages.at(-1)!.content, /只输出新结果/);
    return { text: '新结果', model: 'fixture' };
  });
  const chunks: string[] = [];
  const result = db.ask('a', { type: 'send', question: '旧要求', thinking },
    (thread) => { run = thread.messages.at(-1)!.run!.id; }, (v) => chunks.push(v));
  await arrived.promise;
  db.control('a', run, { type: 'supplement', text: '只输出新结果' });
  try {
    assert.ok(aborted);
    const last = (await result).thread.messages.at(-1)!;
    assert.equal(last.content, '新结果');
    assert.equal(last.run!.applied, 1);
    assert.equal(requests, 2);
  } finally { release.resolve(); }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(chunks, ['旧正文']);
});

test('上轮有效计划可衔接，任务修订后旧计划不再作为有效进度', async (t) => {
  const core = createHacore(), db = new Conversations(':memory:', () => core);
  t.after(() => db.close());
  core.register(runLoop, boundedLoop);
  let prompt = '';
  core.register(generateMessage, ({ messages }) => {
    prompt = messages.at(-1)!.content;
    if (prompt.endsWith('先计划')) return { model:'test', text:'', toolCalls:[
      { id:'p', name:'task.manage', arguments:JSON.stringify({ action:'create', title:'核对任务', steps:'查资料|写结论', start:'1' }) }] };
    return { model:'test', text:'已接收' };
  });
  for (const revise of [false,true]) {
    const id = String(revise);
    let changed = false;
    await db.ask(id, { type:'send',question:'先计划' }, (thread) => {
      const run = thread.messages.at(-1)!.run!;
      if (run.tasks?.length && revise && !changed) {
        changed = true;
        db.control(id, run.id, { type:'supplement', text:'取消原计划' });
      }
    }, () => {});
    const next = await db.ask(id, { type:'send', question:'目前进展' }, () => {}, () => {});
    assert.equal(prompt.includes('上轮任务清单仅供衔接'), !revise);
    assert.equal(!!next.thread.messages.at(-1)!.context?.plan, !revise);
  }
});
