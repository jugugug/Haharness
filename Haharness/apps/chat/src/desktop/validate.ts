import { isDeepSeekModelId, isReasoningEffort, type DeepSeekModelId, type ReasoningEffort } from '@haharness/model';
import type { Material, Mention } from './protocol.js';

export const maxQuestionLength = 100_000;
export const maxMaterialItems = 16;
export const maxMaterialImages = 4;
export const maxMaterialText = 12_000;

export function requireText(value: unknown, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error('无效文本');
  return value.trim();
}

export function requireUuid(value: unknown, label = '无效会话'): string {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/.test(value)) throw new Error(label);
  return value;
}

export interface MaterialValidationOptions {
  strictImage?: boolean;
  strictMessageId?: boolean;
}

export function validateMaterials(value: unknown, options: MaterialValidationOptions = {}): Material[] {
  const { strictImage = true, strictMessageId = true } = options;
  const list = value === undefined ? [] : value;
  if (!Array.isArray(list) || list.length > maxMaterialItems) throw new Error('附带资料过多');
  if (list.filter((m) => m && typeof m === 'object' && 'imageUrl' in m && m.imageUrl).length > maxMaterialImages)
    throw new Error('单次最多 4 张图片');
  const materials: Material[] = list.map((raw) => {
    if (!raw || typeof raw !== 'object') throw new Error('无效的附带资料');
    const m = raw as Record<string, unknown>;
    if (typeof m.text !== 'string' || !m.text.trim() || m.text.length > maxMaterialText || m.text.includes('\0'))
      throw new Error('无效的附带资料');
    if (m.imageUrl !== undefined) {
      if (typeof m.imageUrl !== 'string' || !m.imageUrl.trim() || m.imageUrl.length > 4_000_000)
        throw new Error('图片无效');
      if (strictImage && !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(m.imageUrl))
        throw new Error('图片无效');
    }
    let message: string | undefined;
    if (m.message !== undefined) {
      message = strictMessageId ? requireUuid(m.message) : requireText(m.message, 128);
    }
    let attachment: string | undefined;
    if (m.attachment !== undefined && !message) {
      attachment = strictMessageId ? requireUuid(m.attachment, '无效附件标识') : requireText(m.attachment, 128);
    }
    return {
      ...(m.reusable === true && !message && { reusable: true }),
      ...(typeof m.imageUrl === 'string' && { imageUrl: m.imageUrl }),
      ...(m.location !== undefined && { location: requireText(m.location, 200) }),
      ...(attachment !== undefined && { attachment }),
      title: requireText(m.title, 160),
      text: m.text,
      ...(message !== undefined && { message }),
    };
  });
  if (materials.reduce((n, m) => n + m.text.length, 0) > maxMaterialText) throw new Error('附带资料过长');
  return materials;
}

export function validateMentionsField(value: unknown): Mention[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 32) throw new Error('无效提及');
  return value as Mention[];
}

export function checkMaterialCapacity(all: readonly Material[]) {
  if (all.length > maxMaterialItems) throw new Error('本任务累计资料超过 16 个片段，请减少勾选范围。');
  if (all.filter((p) => p.imageUrl).length > maxMaterialImages) throw new Error('本任务累计图片超过 4 张，请减少图片数量。');
  if (all.reduce((n, p) => n + p.text.length, 0) > maxMaterialText) throw new Error('本任务累计资料超过 12,000 字，请减少勾选范围。');
}

export function validateModelField(value: unknown): DeepSeekModelId | undefined {
  if (value === undefined) return undefined;
  if (!isDeepSeekModelId(value)) throw new Error('不支持的模型选择，请重新选择可用模型。');
  return value;
}

export function validateEffortField(value: unknown): ReasoningEffort | undefined {
  if (value === undefined) return undefined;
  if (!isReasoningEffort(value)) throw new Error('不支持的思考强度，请重新选择。');
  return value;
}
