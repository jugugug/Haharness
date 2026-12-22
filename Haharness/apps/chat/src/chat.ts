import type { RunContext } from '@haharness/hacore';
import { generateText, type TextMessage } from '@haharness/model';

/** 每个 Chat 单独保存本次会话，调用方按轮次等待回复。 */
export function createChat(core: RunContext) {
  let history: TextMessage[] = [];
  return async function ask(question: string) {
    const user: TextMessage = { role: 'user', content: question.trim() };
    if (!user.content) throw new TypeError('问题不能为空。');
    const messages = [...history, user];
    const reply = await core.run(generateText, { messages });
    // 失败的轮次不进入下一次请求。
    history = [...messages, { role: 'assistant', content: reply.text }];
    return reply;
  };
}
