import { installContext } from '@haharness/context';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createHacore, type Install, type Source } from '@haharness/hacore';
import {
  createDeepSeek,
  createDeepSeekAsr,
  createDeepSeekImageSearch,
  createDeepSeekMessages,
  createDeepSeekOcr,
  createDeepSeekTts,
  createDeepSeekVision,
  createDeepSeekWeb,
  generateMessage,
  generateText,
  inspectImage,
  lookupWeb,
  recognizeOcr,
  searchImages,
  synthesizeSpeech,
  transcribeAudio,
} from '@haharness/model';
import { runLoop, boundedLoop } from '@haharness/loop';

export interface ExternalConfig {
  readonly apiKey: string;
  readonly source: 'env' | 'dotenv' | 'none';
}

export function readExternalConfig(
  env: NodeJS.ProcessEnv = process.env,
  dotenvUrl: URL | string = env.HAHARNESS_DOTENV_PATH ?? new URL('../../../.env', import.meta.url),
): ExternalConfig {
  const fromEnv = typeof env.DEEPSEEK_API_KEY === 'string' ? env.DEEPSEEK_API_KEY.trim() : '';
  if (fromEnv) return { apiKey: fromEnv, source: 'env' };
  try {
    if (dotenvUrl && existsSync(dotenvUrl)) {
      const parsed = parseEnv(readFileSync(dotenvUrl, 'utf8')).DEEPSEEK_API_KEY;
      const fromFile = typeof parsed === 'string' ? parsed.trim() : '';
      if (fromFile) return { apiKey: fromFile, source: 'dotenv' };
    }
  } catch { /* 读取 .env 失败时视为未配置外部密钥 */ }
  return { apiKey: '', source: 'none' };
}

function registerRuntime(
  api: Pick<Install, 'register'> & Partial<Pick<Install, 'offer'>>,
  resolve: () => { apiKey: string },
) {
  const { register } = api;
  // Flash 的应用预算按中英文混合文本估算，实际输入用量由会话回传校准。
  installContext(api, { estimated: true, count: ({ parts }) =>
    parts.reduce((n, text) => n + 10 + Math.ceil(Buffer.byteLength(text) / 2), 0) });
  // 查询菜单和声明不能读取凭据。三个延迟加载器在本次装配中共享首次读取的配置。
  let current: { apiKey: string } | undefined;
  const read = () => current ??= resolve();
  register(generateText, { load: () => createDeepSeek(read()) });
  register(generateMessage, { load: () => createDeepSeekMessages(read()) });
  register(lookupWeb, { load: () => createDeepSeekWeb(read()) });
  register(searchImages, { load: () => createDeepSeekImageSearch(read()) });
  register(recognizeOcr, { load: () => createDeepSeekOcr(read()) });
  register(transcribeAudio, { load: () => createDeepSeekAsr(read()) });
  register(synthesizeSpeech, { load: () => createDeepSeekTts(read()) });
  register(inspectImage, { load: () => createDeepSeekVision(read()) });
  register(runLoop, boundedLoop);
}

export function createRuntimeSource(resolve: () => { apiKey: string } = () => readExternalConfig()): Source {
  return { id: 'chat.runtime', install(api) { registerRuntime(api, resolve); } };
}

export const runtimeSource: Source = createRuntimeSource();

export function createRuntime(resolve: () => { apiKey: string } = () => readExternalConfig()) {
  const core = createHacore();
  registerRuntime(core, resolve);
  return core;
}
