import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { ModelError } from '@haharness/model';
import { createRuntime } from './runtime.js';
import { createChat } from './chat.js';

async function main() {
  const ask = createChat(createRuntime());

  async function answer(question: string) {
    const { text, model, totalTokens } = await ask(question);
    const usage = totalTokens === undefined ? '' : ` · ${totalTokens} tokens`;
    console.log(stripVTControlCharacters(`${model}${usage} > ${text}`));
  }

  const args = process.argv.slice(2);
  if (args.length) {
    const question = args.join(' ').trim();
    if (!question) throw new ModelError('请输入非空问题。');
    return answer(question);
  }

  const terminal = createInterface({ input: process.stdin, output: process.stdout, prompt: '你 > ' });
  if (process.stdin.isTTY) {
    console.log('Haharness Chat · DeepSeek（输入 /exit 退出）');
    terminal.prompt();
  }
  try {
    for await (const line of terminal) {
      const question = line.trim();
      if (question === '/exit') break;
      if (question) await answer(question);
      if (process.stdin.isTTY) terminal.prompt();
    }
  } finally {
    terminal.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof ModelError ? error.message : 'Chat 运行失败，请检查本地配置。');
  process.exitCode = 1;
});
