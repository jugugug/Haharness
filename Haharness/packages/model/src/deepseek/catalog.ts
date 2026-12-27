import type { ReasoningEffort } from '../message.js';
import type { ModelInfo } from './account.js';

export type DeepSeekModelId = 'deepseek-flash' | 'deepseek-v4-pro';

export const deepSeekModels = Object.freeze({
  flash: 'deepseek-flash' as const,
  pro: 'deepseek-v4-pro' as const,
});

export const reasoningEfforts: readonly ReasoningEffort[] = Object.freeze(['off', 'low', 'high', 'max']);

export interface ProductModelSpec {
  readonly id: DeepSeekModelId;
  readonly label: string;
  readonly shortLabel: string;
  readonly defaultInputModalities: readonly string[];
  readonly efforts: readonly ReasoningEffort[];
  readonly contextBudget: {
    readonly capacity: number;
    readonly reserve: number;
    readonly about: number;
    readonly summary: number;
  };
}

export const deepSeekCatalog: readonly ProductModelSpec[] = Object.freeze([
  Object.freeze({
    id: 'deepseek-flash',
    label: 'DeepSeek Flash',
    shortLabel: 'Flash',
    defaultInputModalities: Object.freeze(['text', 'image']),
    efforts: reasoningEfforts,
    contextBudget: Object.freeze({ capacity: 32768, reserve: 4096, about: 6800, summary: 2400 }),
  }),
  Object.freeze({
    id: 'deepseek-v4-pro',
    label: 'DeepSeek Pro',
    shortLabel: 'Pro',
    defaultInputModalities: Object.freeze(['text']),
    efforts: reasoningEfforts,
    contextBudget: Object.freeze({ capacity: 65536, reserve: 8192, about: 6800, summary: 3200 }),
  }),
]);

export interface ResolvedModelOption {
  readonly id: DeepSeekModelId;
  readonly label: string;
  readonly shortLabel: string;
  readonly available: boolean;
  readonly verified: boolean;
  readonly supportsImage: boolean;
  readonly efforts: readonly ReasoningEffort[];
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
}

export function isDeepSeekModelId(value: unknown): value is DeepSeekModelId {
  return value === 'deepseek-flash' || value === 'deepseek-v4-pro';
}

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return value === 'off' || value === 'low' || value === 'high' || value === 'max';
}

export function getDeepSeekModelSpec(id?: string): ProductModelSpec {
  return deepSeekCatalog.find((item) => item.id === id) ?? deepSeekCatalog[0]!;
}

/**
 * 将 GET /models 返回的账户可用模型与产品白名单做保守交集。
 * 接口返回新模型不会自动纳入产品；尚未拉取模型列表时按产品目录保守开放并标记 verified=false。
 */
export function resolveDeepSeekModels(listed?: readonly ModelInfo[]): ResolvedModelOption[] {
  const verified = listed !== undefined;
  const byId = new Map<string, ModelInfo>();
  for (const item of listed ?? []) byId.set(item.id, item);
  return deepSeekCatalog.map((spec) => {
    const remote = byId.get(spec.id);
    const available = !verified || !!remote;
    const modalities = remote?.inputModalities ?? spec.defaultInputModalities;
    return {
      id: spec.id,
      label: spec.label,
      shortLabel: spec.shortLabel,
      available,
      verified,
      supportsImage: modalities.includes('image'),
      efforts: spec.efforts,
      ...(remote?.contextWindow !== undefined && { contextWindow: remote.contextWindow }),
      ...(remote?.maxOutputTokens !== undefined && { maxOutputTokens: remote.maxOutputTokens }),
    };
  });
}
