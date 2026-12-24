import { buildContext, createBuilder } from '@haharness/context';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createHacore } from '@haharness/hacore';
import { createDeepSeek, createDeepSeekMessages, createDeepSeekWeb, lookupWeb, generateMessage, generateText } from '@haharness/model';
import { runLoop, boundedLoop } from '@haharness/loop';

export function createRuntime() {
  const file = new URL('../../../.env', import.meta.url);
  const apiKey = process.env.DEEPSEEK_API_KEY ||
    (existsSync(file) ? parseEnv(readFileSync(file, 'utf8')).DEEPSEEK_API_KEY : '');
  const core = createHacore();
  // Flash 的应用预算按中英文混合文本估算，实际输入用量由会话回传校准。
  core.register(buildContext, createBuilder({ estimated: true, count: ({ parts }) =>
    parts.reduce((n, text) => n + 10 + Math.ceil(Buffer.byteLength(text) / 2), 0) }));
  const config = { apiKey: apiKey ?? '' };
  core.register(generateText, createDeepSeek(config));
  core.register(generateMessage, createDeepSeekMessages(config));
  core.register(lookupWeb, createDeepSeekWeb(config));
  core.register(runLoop, boundedLoop);
  return core;
}
