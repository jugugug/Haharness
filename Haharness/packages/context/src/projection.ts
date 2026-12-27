// 只依赖调用和回执的结构。宿主决定内容是否失效，压缩只丢弃完整的早期调用组。
interface Step {
  readonly role: string;
  readonly content: string;
  readonly callId?: string;
  readonly toolCalls?: readonly { id: string; name: string }[];
}
interface ResultPolicy {
  content: string;
  fixed?: boolean;
  compressed?: boolean;
}

export function projectResults<T extends Step>(steps: readonly T[], options: {
  maxBytes?: number | undefined;
  windowBytes?: number;
  resultLimit?: number;
  // 逆序访问保留的回执，允许按最近一次变更淘汰旧数据。
  project?: (name: string, callId: string, content: string) => ResultPolicy;
}) {
  const { maxBytes, resultLimit = 14_000 } = options;
  const stubOverhead = 192;
  const minMessageBytes = (step: T) =>
    (step.role === 'tool' ? stubOverhead : Buffer.byteLength(JSON.stringify(step))) + 8;
  let first = 0;
  if (options.windowBytes !== undefined) {
    const cap = maxBytes !== undefined ? Math.min(options.windowBytes, maxBytes) : options.windowBytes;
    let bytes = 0;
    for (let i = steps.length - 1; i >= 0; i--) {
      bytes += Buffer.byteLength(JSON.stringify(steps[i]));
      if (steps[i]!.role !== 'assistant') continue;
      if (bytes > cap && first > i) break;
      first = i;
    }
  }
  if (maxBytes !== undefined) {
    let minTotal = 0;
    for (let i = first; i < steps.length; i++) minTotal += minMessageBytes(steps[i]!);
    while (minTotal > maxBytes) {
      const nextAssistant = steps.findIndex((s, idx) => idx > first && s.role === 'assistant');
      if (nextAssistant < 0) break;
      for (let i = first; i < nextAssistant; i++) minTotal -= minMessageBytes(steps[i]!);
      first = nextAssistant;
    }
  }
  const projected = steps.slice(first);
  const fixedBytes = projected.reduce((n, s) => n + (s.role === 'tool' ? 8 : Buffer.byteLength(JSON.stringify(s)) + 8), 0);
  let remaining = maxBytes !== undefined ? Math.min(resultLimit, Math.max(0, maxBytes - fixedBytes)) : resultLimit;
  let earlierTools = projected.filter((s) => s.role === 'tool').length;
  let compressedCount = steps.slice(0, first).filter(s => s.role === 'tool').length;
  const names = new Map<string, string>();
  for (const step of projected) {
    for (const call of step.toolCalls ?? []) names.set(call.id, call.name);
  }
  for (let i = projected.length - 1; i >= 0; i--) {
    const step = projected[i]!;
    if (step.role !== 'tool') continue;
    const id = step.callId;
    const name = id && names.get(id);
    if (!name || !id) throw new TypeError('工具回执缺少配对调用');
    earlierTools--;
    const available = Math.max(0, remaining - earlierTools * stubOverhead);
    const policy = options.project?.(name, id, step.content);
    let content = policy?.content ?? step.content;
    if (policy?.compressed) compressedCount++;
    if (!policy?.fixed) {
      const size = Buffer.byteLength(JSON.stringify({ ...step, content }));
      const omitted = JSON.stringify({ status: 'omitted', reason: '旧结果超出预算，必要时按页读取' });
      if (size > 6_000 && available > 4_000) {
        content = JSON.stringify({ status: 'partial', excerpt: content.slice(0, 900),
          message: '仅保留开头，请按需缩小范围或分页读取。' });
        compressedCount++;
      } else if (size > available && Buffer.byteLength(omitted) < Buffer.byteLength(content)) {
        content = omitted;
        compressedCount++;
      }
    }
    const next = content === step.content ? step : { ...step, content };
    projected[i] = next;
    remaining = Math.max(0, remaining - Buffer.byteLength(JSON.stringify(next)));
  }
  return { projected, compressedCount };
}

export function excerptText(text: string, limit: number): string {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError('无效的摘录长度');
  const clean = text.trim();
  if (clean.length <= limit) return clean;
  const head = Math.ceil(limit * 0.55);
  const tail = limit - head;
  return clean.slice(0, head) + '\n…（中间省略 ' + (clean.length - limit) + ' 字）…\n' + clean.slice(clean.length - tail);
}

export function calibrate(factor: number, actual: number, estimated: number) {
  if (estimated <= 0 || actual <= 0) return factor;
  return Math.min(1.5, Math.max(0.75, factor * (0.7 + 0.3 * actual / estimated)));
}
