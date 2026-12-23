import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createHacore } from '@haharness/hacore';
import { createDeepSeek, generateText } from '@haharness/model';

export function createRuntime() {
  const file = new URL('../../../.env', import.meta.url);
  const apiKey = process.env.DEEPSEEK_API_KEY ||
    (existsSync(file) ? parseEnv(readFileSync(file, 'utf8')).DEEPSEEK_API_KEY : '');
  const core = createHacore();
  core.register(generateText, createDeepSeek({ apiKey: apiKey ?? '' }));
  return core;
}
