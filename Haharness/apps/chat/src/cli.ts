import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseEnv, stripVTControlCharacters } from 'node:util';
import { createHacore } from '@haharness/hacore';
import { createDeepSeek, generateText, ModelError } from '@haharness/model';
import { createChat } from './chat.js';

function readApiKey(): string {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY;
  const file = new URL('../../../.env', import.meta.url);
  if (!existsSync(file)) return '';
  return parseEnv(readFileSync(file, 'utf8')).DEEPSEEK_API_KEY ?? '';
}

async function main() {
  const core = createHacore();
  core.register(generateText, createDeepSeek({ apiKey: readApiKey() }));
  const ask = createChat(core);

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
