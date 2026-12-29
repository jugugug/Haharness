import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assemble, type Source } from '@haharness/hacore';
import { abilityPoint } from '@haharness/ability';
import { installContext } from '@haharness/context';
import { boundedLoop, runLoop } from '@haharness/loop';
import { generateMessage, lookupWeb, ModelError, type MessageInput } from '@haharness/model';
import { Conversations, chatSources } from '@haharness/chat/conversations';

const noop = () => {};
const direct = ['memory.search', 'memory.read', 'memory.update_about', 'memory.save', 'memory.update', 'memory.forget',
  'recall.search', 'recall.read', 'task.manage'];
const web = ['web.search', 'web.read'];

function fixture(network: boolean, sources: readonly Source[] = chatSources) {
  const requests: MessageInput[] = [];
  let loads = 0;
  const runtime = assemble([...sources, { id: 'test', install({ register }) {
    register(runLoop, boundedLoop);
    if (network) register(lookupWeb, { load() { loads++; throw new Error('不应加载网页实现'); } });
    register(generateMessage, input => {
      requests.push(input);
      return { model: 'mock', text: '完成' };
    });
  } }]);
  return { db: new Conversations(':memory:', () => runtime), requests, loads: () => loads };
}

test('声明装配顺序不影响提及、原有工具顺序、参数和申请说明。查询与介绍均不加载网页实现', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 27) });
  const cases = [
    { question: '你好' },
    { question: '介绍 @Task', mentions: [{ id: 'manage.task', offset: 3 }] },
    { question: '公开资料', web: true },
    { question: '@深度研究', mentions: [{ id: 'deep_research', offset: 0 }] },
  ];
  const samples = [];
  for (const sources of [chatSources, [...chatSources].reverse()]) {
    const { db, requests, loads } = fixture(true, sources);
    t.after(() => db.close());
    assert.deepEqual(db.choices().map(c => c.id), ['deep_research', 'manage.task']);
    for (const [i, action] of cases.entries()) {
      const result = await db.ask('t' + i, { type: 'send', ...action }, noop, noop);
      assert.equal(result.thread.messages.at(-1)?.status, 'complete');
    }
    assert.deepEqual(requests.map(r => r.tools.map(t => t.id)), [
      [...direct, 'tools.request', 'agent.find'], [...direct, 'tools.request', 'agent.find'],
      [...direct, ...web, 'tools.request', 'agent.find'],
      [...direct, ...web, 'research.sources', 'research.record', 'research.verify', 'research.list', 'agent.find'],
    ]);
    assert.equal(loads(), 0);
    samples.push(requests.map(({ tools, messages }) => ({ tools, system: messages[0]?.content })));
  }
  assert.deepEqual(samples[0], samples[1]);
});

test('缺少网页实现时隐藏研究与申请，拒绝失效的提及或联网要求，普通工具仍可用', async t => {
  const { db, requests } = fixture(false);
  t.after(() => db.close());
  assert.deepEqual(db.choices().map(c => c.id), ['manage.task']);
  await assert.rejects(db.ask('a', { type: 'send', question: '查', web: true }, noop, noop), /没有联网实现/);
  await assert.rejects(db.ask('a', { type: 'send', question: '@深度研究',
    mentions: [{ id: 'deep_research', offset: 0 }] }, noop, noop), /重新选择/);
  assert.equal(db.list().length, 0);
  await db.ask('a', { type: 'send', question: '你好' }, noop, noop);
  assert.deepEqual(requests[0]!.tools.map(t => t.id), [...direct, 'agent.find']);
  assert.doesNotMatch(JSON.stringify(requests[0]!.messages), /deep_research/);
});

test('菜单分页不截断可申请集合，公开提及只传递白名单字段', async t => {
  const { db, requests } = fixture(false, [...chatSources, { id: 'extra', install({ offer }) {
    for (let i = 0; i < 60; i++) {
      const id = 'topic.' + i;
      offer(abilityPoint, id, { id, title: '资料' + i, description: '公开说明', requestable: true,
        mentionable: true, tools: [], targets: { search: () => [], resolve: () => undefined } });
    }
  } }]);
  t.after(() => db.close());
  assert.equal(db.choices().length, 20);
  const [choice] = db.choices('资料59');
  assert.equal(choice?.id, 'topic.59');
  assert.ok(choice && !('targets' in choice) && !('tools' in choice));
  await db.ask('a', { type: 'send', question: '介绍' }, noop, noop);
  assert.match(JSON.stringify(requests[0]!.messages), /topic\.59/);
});

test('缺少可选任务和研究来源仍可聊天，不暴露缺失操作或接受对应提及', async t => {
  const sources = chatSources.filter(s => !['ability.manage', 'ability.research'].includes(s.id));
  const { db, requests } = fixture(true, sources);
  t.after(() => db.close());
  assert.deepEqual(db.choices(), []);
  const result = await db.ask('ordinary', { type: 'send', question: '你好' }, noop, noop);
  assert.equal(result.thread.messages.at(-1)?.status, 'complete');
  assert.deepEqual(requests[0]!.tools.map(t => t.id), [...direct.slice(0, -1), 'agent.find']);
  await assert.rejects(db.ask('m', { type: 'send', question: '@Task',
    mentions: [{ id: 'manage.task', offset: 0 }] }, noop, noop));
  assert.equal(requests.length, 1);
});

test('记忆工具来源独立于历史工具，能力描述不授予陌生操作', async t => {
  const { db, requests } = fixture(false, [...chatSources.filter(s => s.id !== 'memory.personal'), {
    id: 'external', install({ offer }) {
      offer(abilityPoint, 'demo.notes', { id: 'demo.notes', title: '记录', description: '公开说明',
        mentionable: true, tools: ['memory.search', 'unknown.write'] });
    },
  }]);
  t.after(() => db.close());
  db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });
  await db.ask('history', { type: 'send', question: '@记录', mentions: [{ id: 'demo.notes', offset: 0 }] }, noop, noop);
  assert.deepEqual(requests[0]!.tools.map(t => t.id),
    ['task.manage', 'history.search', 'history.list', 'history.read', 'agent.find']);
});

test('修订预检与实际请求共用装配的计数器，拒绝超限修订不打断旧推理', async t => {
  const started = Promise.withResolvers<void>();
  const requests: MessageInput[] = [];
  const runtime = assemble([...chatSources, { id: 'metered', install(api) {
    installContext(api, { estimated: true, count: ({ id, parts }) =>
      id === 'current' && parts.join('').includes('拒绝标志') ? 40_000 : 1 });
    api.register(runLoop, boundedLoop);
    api.register(generateMessage, async input => {
      requests.push(input);
      if (requests.length === 1) {
        started.resolve();
        return new Promise<never>((_, reject) =>
          input.signal!.addEventListener('abort', () => reject(input.signal!.reason), { once: true }));
      }
      return { model: 'mock', text: '完成' };
    });
  } }]);
  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());
  let runId = '';
  const job = db.ask('a', { type: 'send', question: '初始' }, thread => {
    runId = thread.messages.at(-1)!.run!.id;
  }, noop);
  await started.promise;
  assert.throws(() => db.control('a', runId, { type: 'supplement', text: '拒绝标志' }), /容量/);
  assert.equal(requests[0]!.signal!.aborted, false);
  // 这段文本超过默认字节估算的可用量，注入计数器应当允许。
  const text = 'x'.repeat(30_000);
  db.control('a', runId, { type: 'supplement', text });
  const reply = (await job).thread.messages.at(-1)!;
  assert.equal(requests.length, 2);
  assert.equal(requests[0]!.signal!.aborted, true);
  assert.ok(requests[1]!.messages.some(m => m.content.includes(text)));
  assert.equal(reply.status, 'complete');
  assert.deepEqual(reply.revisions?.map(r => r.text), [text]);
});

test('提示与查找遵守实际来源，缺少申请通道仍能显式提及', async t => {
  for (const absent of ['memory.personal', 'chat.history', 'ability.permissions']) {
    const requests: MessageInput[] = [];
    const runtime = assemble([...chatSources.filter(s => s.id !== absent), { id: 'mock', install({ register }) {
      register(runLoop, boundedLoop);
      register(lookupWeb, () => { throw new Error('不应联网'); });
      register(generateMessage, input => {
        requests.push(input);
        return requests.length === 1 ? { model: 'mock', text: '', toolCalls: [
          { id: 'find', name: 'agent.find', arguments: JSON.stringify({ query: '深度研究' }) },
        ] } : { model: 'mock', text: '完成' };
      });
    } }]);
    const db = new Conversations(':memory:', () => runtime);
    t.after(() => db.close());
    db.change(db.notebook().revision, { type: 'options', key: 'history', value: true });
    db.change(db.notebook().revision, { type: 'save', text: '项目云帆', section: 'memory' });
    db.change(db.notebook().revision, { type: 'about', about: '称呼青叶' });
    await db.ask('a', { type: 'send', question: '查找' }, noop, noop);
    const prompt = requests[0]!.messages[0]!.content;
    assert.match(requests[0]!.messages[1]!.content, /称呼青叶/);
    assert.equal(prompt.includes('memory.search'), absent !== 'memory.personal');
    assert.equal(prompt.includes('recall.search'), absent !== 'memory.personal');
    assert.equal(prompt.includes('history.list'), absent !== 'chat.history');
    assert.equal(prompt.includes('tools.request'), absent !== 'ability.permissions');
    const receipt = requests[1]!.messages.at(-1)!;
    assert.equal(receipt.role, 'tool');
    assert.equal(receipt.content.includes('"mode":"ask"'), absent !== 'ability.permissions');
    if (absent === 'ability.permissions') {
      await db.ask('b', { type: 'send', question: '@深度研究', mentions: [{ id: 'deep_research', offset: 0 }] }, noop, noop);
      assert.ok(requests.at(-1)!.tools.some(tool => tool.id === 'research.record'));
    }
  }
});

test('历史摘录放不下时先拒绝修订，能压缩旧稿时保留摘录并继续', async t => {
  const requests: MessageInput[] = [];
  const runtime = assemble([...chatSources, { id: 'boundary', install(api) {
    installContext(api, { estimated: false, count({ id, parts }) {
      if (id.startsWith('turn:')) return 4_000;
      if (id.startsWith('summary:')) return 500;
      if (id !== 'current') return 10;
      const text = parts.join('');
      if (text.includes('过长')) return 28_400;
      return text.includes('压缩') ? 28_000 + (text.includes('旧稿标记') ? 400 : 0) : 100;
    } });
    api.register(runLoop, boundedLoop);
    api.register(generateMessage, input => {
      requests.push(input);
      if (requests.length === 2) {
        input.onDelta?.('旧稿标记');
        assert.throws(() => db.control('a', run, { type: 'supplement', text: '过长' }), /容量/);
        assert.equal(input.signal!.aborted, false);
        db.control('a', run, { type: 'supplement', text: '压缩' });
      }
      return { model: 'mock', text: '完成' };
    });
  } }]);
  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());
  let run = '';
  await db.ask('a', { type: 'send', question: '决定保留蓝色' }, noop, noop);
  const { thread } = await db.ask('a', { type: 'send', question: '修改' }, row => {
    run = row.messages.at(-1)!.run!.id;
  }, noop);
  const answer = thread.messages.at(-1)!;
  assert.equal(answer.status, 'complete', answer.error);
  assert.equal(requests.length, 3);
  assert.deepEqual(answer.revisions?.map(r => r.text), ['压缩']);
  assert.equal(answer.revisions?.[0]?.before, '旧稿标记');
  assert.equal(answer.context?.excerpts[0]?.text, '决定保留蓝色');
  assert.doesNotMatch(requests.at(-1)!.messages.at(-1)!.content, /旧稿标记/);
});

test('写记忆后恢复期间预检按修订后恢复的写工具计费，拒绝不打断、重试不重复保存', async t => {
  const requests: MessageInput[] = [];
  const runtime = assemble([...chatSources, { id: 'boundary', install(api) {
    installContext(api, { estimated: false, count({ id, parts }) {
      if (id === 'current' && parts.join('').includes('过长')) return 28_400;
      if (id === 'tools' && parts.some(p => p.includes('"id":"memory.save"'))) return 500;
      return 10;
    } });
    api.register(runLoop, boundedLoop);
    api.register(generateMessage, input => {
      requests.push(input);
      if (requests.length === 1) return { model: 'mock', text: '', toolCalls: [
        { id: 'save', name: 'memory.save', arguments: JSON.stringify({ text: '叫我小竹', category: 'nickname' }) },
      ] };
      if (requests.length === 2) throw new ModelError('超时', 'MODEL_TIMEOUT');
      if (requests.length === 3) {
        assert.ok(!input.tools.some(x => x.id === 'memory.save'));
        assert.throws(() => db.control('a', run, { type: 'supplement', text: '过长' }), /容量/);
        assert.equal(input.signal!.aborted, false);
        db.control('a', run, { type: 'supplement', text: '简短' });
      }
      return { model: 'mock', text: '完成' };
    });
  } }]);
  const db = new Conversations(':memory:', () => runtime);
  t.after(() => db.close());
  let run = '';
  const { thread } = await db.ask('a', { type: 'send', question: '请记住叫我小竹' }, row => {
    run = row.messages.at(-1)!.run!.id;
  }, noop);
  const answer = thread.messages.at(-1)!;
  assert.equal(answer.status, 'complete', answer.error);
  assert.equal(requests.length, 4);
  assert.ok(requests[3]!.tools.some(x => x.id === 'memory.save'));
  assert.deepEqual(answer.revisions?.map(r => r.text), ['简短']);
  assert.equal(answer.memoryChanges?.length, 1);
});
