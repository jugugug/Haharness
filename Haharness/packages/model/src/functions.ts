import { ModelError } from './generate-text.js';
import type { MessageInput, ToolCall } from './message.js';

function wireName(name: string) {
  const key = name.replaceAll('.', '_');
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(key)) throw new ModelError('工具名称无效。');
  return key;
}

export function validateToolNames(ids: readonly string[]) {
  if (new Set(ids.map(wireName)).size !== ids.length) throw new ModelError('模型工具名称冲突。');
}

export function encode({ tools, messages }: MessageInput) {
  const names = new Map<string, string>();
  const functions = tools.map(({ id, description, parameters }) => {
    const name = wireName(id);
    if (names.has(name)) throw new ModelError('模型工具名称冲突。');
    names.set(name, id);
    return { type: 'function', function: { name, description, parameters } };
  });
  const pending = new Set<string>();
  const seen = new Set<string>();
  const input = messages.map((m) => {
    if (m.role === 'tool') {
      if (!pending.delete(m.callId) || !m.content) throw new ModelError('工具结果无法配对。');
      return { role: m.role, tool_call_id: m.callId, content: m.content };
    }
    if (pending.size) throw new ModelError('缺少工具结果。');
    if (m.role === 'assistant' && 'toolCalls' in m && m.toolCalls.length) {
      const tool_calls = m.toolCalls.map(({ id, name, arguments: args }) => {
        if (!id.trim() || seen.has(id)) throw new ModelError('调用标识无效。');
        seen.add(id);
        pending.add(id);
        return { id, type: 'function', function: { name: wireName(name), arguments: args } };
      });
      return { role: m.role, content: m.content || null, tool_calls };
    }
    if (!['system', 'user', 'assistant'].includes(m.role) || !m.content.trim()) throw new ModelError('无效消息。');
    if ('images' in m && m.images?.length) {
      if (m.role !== 'user' || m.images.length > 4 || m.images.some((url) =>
        url.length > 4_000_000 || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(url))) {
        throw new ModelError('请使用本地解析后的图片，单次最多 4 张。');
      }
      return { role: m.role, content: [{ type: 'text', text: m.content },
        ...m.images.map((url) => ({ type: 'image_url', image_url: { url } }))] };
    }
    return { role: m.role, content: m.content };
  });
  if (!input.length || pending.size) throw new ModelError('请求消息不完整。');
  return { input, functions, names };
}

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalid(): never { throw new ModelError('模型返回的工具调用不完整。', 'MODEL_PROTOCOL_INVALID'); }

export class Calls {
  private readonly items = new Map<number, ToolCall>();
  constructor(private readonly names: Map<string, string>) {}

  add(raw: unknown, stream: boolean): boolean {
    if (raw == null) return false;
    if (!Array.isArray(raw)) invalid();
    let progressed = false;
    for (const [i, part] of raw.entries()) {
      if (!object(part) || (part.type != null && part.type !== 'function')) invalid();
      const index = stream ? part.index : i;
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= 64) invalid();
      const item = this.items.get(index) ?? { id: '', name: '', arguments: '' };
      const fn = part.function ?? {};
      if (!object(fn)) invalid();
      if (part.id != null) {
        if (typeof part.id !== 'string' || (item.id && item.id !== part.id)) invalid();
        if (!item.id && part.id.trim()) progressed = true;
        item.id = part.id;
      }
      if (fn.name != null) {
        if (typeof fn.name !== 'string') invalid();
        if (fn.name.trim()) progressed = true;
        item.name += fn.name;
      }
      if (fn.arguments != null) {
        if (typeof fn.arguments !== 'string') invalid();
        if (fn.arguments.trim()) progressed = true;
        item.arguments += fn.arguments;
      }
      if (item.arguments.length > 16384 || item.id.length > 256 || item.name.length > 128) invalid();
      this.items.set(index, item);
    }
    return progressed;
  }

  finish(reason: unknown) {
    if (reason === 'stop' && !this.items.size) return undefined;
    if (reason !== 'tool_calls' || !this.items.size) invalid();
    const seen = new Set<string>();
    return Array.from({ length: this.items.size }, (_, index) => {
      const item = this.items.get(index);
      if (!item?.id.trim() || seen.has(item.id) || !item.arguments || !this.names.has(item.name)) invalid();
      seen.add(item.id);
      return { ...item, name: this.names.get(item.name)! };
    });
  }
}
