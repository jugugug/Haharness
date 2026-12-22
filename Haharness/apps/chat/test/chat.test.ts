import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore } from '@haharness/hacore';
import { generateText, type TextMessage } from '@haharness/model';
import { createChat } from '@haharness/chat';

test('Chat 通过同一个 Hacore 使用模型能力，每个会话只携带自己的历史', async () => {
  const core = createHacore();
  const requests: (readonly TextMessage[])[] = [];
  core.register(generateText, ({ messages }) => {
    requests.push(messages);
    return { model: 'offline', text: '你好' };
  });
  const ask = createChat(core);
  assert.equal((await ask('第一轮')).text, '你好');
  await ask('第二轮');
  await createChat(core)('另一个会话');
  assert.deepEqual(requests, [
    [{ role: 'user', content: '第一轮' }],
    [
      { role: 'user', content: '第一轮' },
      { role: 'assistant', content: '你好' },
      { role: 'user', content: '第二轮' },
    ],
    [{ role: 'user', content: '另一个会话' }],
  ]);
});

test('空白输入不调用模型，失败轮次不会进入下一次请求', async () => {
  const core = createHacore();
  let calls = 0;
  core.register(generateText, ({ messages }) => {
    if (++calls === 1) throw new Error('offline');
    assert.deepEqual(messages, [{ role: 'user', content: '重试' }]);
    return { model: 'offline', text: '成功' };
  });
  const ask = createChat(core);
  await assert.rejects(ask('  '), TypeError);
  await assert.rejects(ask('失败'), /offline/);
  assert.equal((await ask('重试')).text, '成功');
  assert.equal(calls, 2);
});
