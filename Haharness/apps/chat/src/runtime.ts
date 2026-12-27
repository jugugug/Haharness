import { installContext } from '@haharness/context';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createHacore, type Install, type Source } from '@haharness/hacore';
import { createDeepSeek, createDeepSeekMessages, createDeepSeekWeb, lookupWeb, generateMessage, generateText } from '@haharness/model';
import { runLoop, boundedLoop } from '@haharness/loop';

function config() {
  const file = new URL('../../../.env', import.meta.url);
  const apiKey = process.env.DEEPSEEK_API_KEY ||
    (existsSync(file) ? parseEnv(readFileSync(file, 'utf8')).DEEPSEEK_API_KEY : '');
  return { apiKey: apiKey ?? '' };
}

function registerRuntime(api: Pick<Install, 'register'> & Partial<Pick<Install, 'offer'>>) {
  const { register } = api;
  // Flash 的应用预算按中英文混合文本估算，实际输入用量由会话回传校准。
  installContext(api, { estimated: true, count: ({ parts }) =>
    parts.reduce((n, text) => n + 10 + Math.ceil(Buffer.byteLength(text) / 2), 0) });
  // 查询菜单和声明不能读取凭据。三个延迟加载器在本次装配中共享首次读取的配置。
  let current: ReturnType<typeof config> | undefined;
  const read = () => current ??= config();
  register(generateText, { load: () => createDeepSeek(read()) });
  register(generateMessage, { load: () => createDeepSeekMessages(read()) });
  register(lookupWeb, { load: () => createDeepSeekWeb(read()) });
  register(runLoop, boundedLoop);
}

export const runtimeSource: Source = { id: 'chat.runtime', install(api) { registerRuntime(api); } };

export function createRuntime() {
  const core = createHacore();
  registerRuntime(core);
  return core;
}
