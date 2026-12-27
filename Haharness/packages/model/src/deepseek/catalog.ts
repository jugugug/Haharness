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
  readonly effortVerified: boolean;
  readonly supportsImage: boolean;
  readonly efforts: readonly ReasoningEffort[];
  readonly defaultEffort?: ReasoningEffort;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
}

export function isDeepSeekModelId(value: unknown): value is DeepSeekModelId {
  return value === 'deepseek-flash' || value === 'deepseek-v4-pro';
}

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return value === 'off' || value === 'low' || value === 'high' || value === 'max';
}

export function isEffortSupported(
  option: Pick<ResolvedModelOption, 'efforts'>,
  effort: ReasoningEffort,
): boolean {
  return option.efforts.includes(effort);
}

export function getDeepSeekModelSpec(id?: string): ProductModelSpec {
  return deepSeekCatalog.find((item) => item.id === id) ?? deepSeekCatalog[0]!;
}

const activeEfforts: readonly Exclude<ReasoningEffort, 'off'>[] = Object.freeze(['low', 'high', 'max']);

function resolveEfforts(
  remote: ModelInfo | undefined,
  fallback: readonly ReasoningEffort[],
): { efforts: readonly ReasoningEffort[]; effortVerified: boolean; defaultEffort?: ReasoningEffort } {
  if (!remote?.effort) {
    return { efforts: fallback, effortVerified: false };
  }
  const declared = new Set(remote.effort.supportedLevels);
  const supportedActive = activeEfforts.filter((level) => declared.has(level));
  const efforts: ReasoningEffort[] = ['off', ...supportedActive];
  const rawDefault = remote.effort.defaultLevel;
  const mappedDefault: ReasoningEffort | undefined = rawDefault === 'none' || rawDefault === 'off'
    ? 'off'
    : isReasoningEffort(rawDefault)
      ? rawDefault
      : undefined;
  const defaultEffort = mappedDefault && efforts.includes(mappedDefault) ? mappedDefault : undefined;
  return {
    efforts,
    effortVerified: true,
    ...(defaultEffort && { defaultEffort }),
  };
}

/**
 * 将 GET /models 返回的账户可用模型与产品白名单做保守交集。
 * 接口返回新模型不会自动纳入产品；同时依据官方 effort.supported_levels 适配思考强度，
 * 元数据缺失时保守回退静态规格并标记 effortVerified=false。
 */
export function resolveDeepSeekModels(listed?: readonly ModelInfo[]): ResolvedModelOption[] {
  const verified = listed !== undefined;
  const byId = new Map<string, ModelInfo>();
  for (const item of listed ?? []) byId.set(item.id, item);
  return deepSeekCatalog.map((spec) => {
    const remote = byId.get(spec.id);
    const available = !verified || !!remote;
    const modalities = remote?.inputModalities ?? spec.defaultInputModalities;
    const { efforts, effortVerified, defaultEffort } = resolveEfforts(remote, spec.efforts);
    return {
      id: spec.id,
      label: spec.label,
      shortLabel: spec.shortLabel,
      available,
      verified,
      effortVerified,
      supportsImage: modalities.includes('image'),
      efforts,
      ...(defaultEffort && { defaultEffort }),
      ...(remote?.contextWindow !== undefined && { contextWindow: remote.contextWindow }),
      ...(remote?.maxOutputTokens !== undefined && { maxOutputTokens: remote.maxOutputTokens }),
    };
  });
}
