import { defineCapability, type Handler, type RunContext } from '@haharness/hacore';
import { generateMessage, ModelError, type GeneratedText, type ModelMessage, type ToolDescription } from '@haharness/model';
import type { ToolCatalog, ToolEvent, ToolResult } from '@haharness/tools';

export type RunState = 'thinking' | 'calling_tool' | 'waiting_approval' | 'completed' | 'cancelled' | 'failed' | 'limited';
export class LoopLimit extends ModelError {}

export interface LoopInput {
  messages: readonly ModelMessage[];
  catalog: ToolCatalog;
  signal: AbortSignal;
  thinking?: boolean;
  onThinking?: () => void;
  maxCalls?: number;
  maxSteps?: number;
  maxParallel?: number;
  failureMode?: 'report' | 'stop';
  checkpoint?: (signal: AbortSignal) => Promise<void>;
  /** 仅中断过期的模型推理，工具和整轮取消仍使用任务信号。 */
  revisionSignal?: () => AbortSignal;
  revision?: () => number;
  onRequest?: (step: number) => void;
  maxTokens?: number;
  maxDuration?: number;
  onState?: (state: RunState) => void;
  /** 在发出下一次请求之前可重做上下文预算，或拒绝继续。 */
  prepare?: (core: RunContext, tools: readonly ToolDescription[], steps: readonly ModelMessage[]) =>
    Promise<readonly ModelMessage[]>;
  /** 在预算计量前由宿主屏蔽过期数据，保留调用和结果配对。 */
  projectSteps?: (steps: readonly ModelMessage[]) => readonly ModelMessage[];
  onDelta?: (text: string) => void;
  /** 若本步最终请求工具，清除本步的临时文本。 */
  onToolStep?: () => void;
  onEvent?: (event: ToolEvent) => void;
}

export const runLoop = defineCapability<LoopInput, GeneratedText>('loop.run');

function feedback(result: ToolResult) {
  if (result.status !== 'success') return JSON.stringify(result);
  const content = JSON.stringify({ status: result.status, data: result.data });
  return Buffer.byteLength(content) <= 8192 ? content :
    JSON.stringify({ status: 'failed', summary: '工具结果过长，请缩小查询范围' });
}

export const boundedLoop: Handler<LoopInput, GeneratedText> = async (input, core) => {
  const { maxDuration = 180_000, onState } = input;
  const timeout = AbortSignal.timeout(maxDuration);
  const done = new AbortController();
  const signal = AbortSignal.any([input.signal, timeout, done.signal]);
  try {
    const result = await run(input, core, signal);
    signal.throwIfAborted();
    onState?.('completed');
    return result;
  } catch (error) {
    const limited = timeout.aborted || error instanceof LoopLimit;
    onState?.(input.signal.aborted ? 'cancelled' : limited ? 'limited' : 'failed');
    if (timeout.aborted && !input.signal.aborted) throw new LoopLimit('本轮运行超时。');
    throw error;
  } finally { done.abort(); }
};

// 即使底层实现未及时响应取消，也不能让迟到的响应推进已终止的循环。
async function untilAbort<T>(job: Promise<T>, signal: AbortSignal) {
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try { return await Promise.race([job, cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}

async function run(input: LoopInput, core: RunContext, signal: AbortSignal): Promise<GeneratedText> {
  const { catalog, maxCalls = 12, maxSteps = 8, maxTokens, onDelta, onState } = input;
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 ||
      (maxTokens !== undefined && (!Number.isSafeInteger(maxTokens) || maxTokens < 1))) {
    throw new RangeError('无效运行预算');
  }
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 0) throw new RangeError('无效工具调用上限');
  const parallel = input.maxParallel ?? 3;
  if (!Number.isSafeInteger(parallel) || parallel < 1) throw new RangeError('无效并发上限');
  async function checkpoint(local = signal) {
    local.throwIfAborted();
    if (input.checkpoint) await untilAbort(input.checkpoint(local), local);
    local.throwIfAborted();
  }
  const seen = new Set<string>();
  const steps: ModelMessage[] = [];
  let tokens = 0;
  let measured = true;
  const attempts = new Map<string, number>();
  const checkBudget = () => {
    if (maxTokens !== undefined && (!measured || tokens >= maxTokens)) throw new LoopLimit('用量未知或已达本轮预算。');
  };
  for (let step = 1; step <= maxSteps; step++) {
    checkBudget();
    signal.throwIfAborted();
    await checkpoint();
    const version = input.revision?.();
    const changed = () => version !== input.revision?.();
    const tools = seen.size < maxCalls && step < maxSteps ? catalog.list().map(({ id, description, parameters }) =>
      ({ id, description, parameters })) : [];
    const working = input.projectSteps?.(steps) ?? steps;
    const base = input.prepare ? await untilAbort(input.prepare(core, tools, working), signal) : input.messages;
    await checkpoint();
    if (changed()) { step--; continue; }
    const revisionSignal = input.revisionSignal?.();
    const inference = revisionSignal ? AbortSignal.any([signal, revisionSignal]) : signal;
    onState?.('thinking');
    input.onRequest?.(step);
    let reply;
    try {
      inference.throwIfAborted();
      reply = await untilAbort(core.run(generateMessage, {
        messages: [...base, ...working], tools, signal: inference, ...(input.thinking && { thinking: true }),
        ...(input.thinking && input.onThinking && { onThinking: () => {
          if (!inference.aborted && !changed()) input.onThinking?.();
        } }), ...(onDelta ? { onDelta: (value: string) => {
          if (!inference.aborted && !changed()) onDelta(value);
        } } : {}),
      }), inference);
    } catch (error) {
      signal.throwIfAborted();
      if (!changed()) throw error;
      measured = false;
      input.onToolStep?.();
      if (step === maxSteps) throw new LoopLimit('步数用尽，补充要求尚未处理，请重新发送。');
      continue;
    }
    await checkpoint();
    measured &&= reply.totalTokens !== undefined;
    tokens += reply.totalTokens ?? 0;
    if (changed()) {
      input.onToolStep?.();
      if (step === maxSteps) throw new LoopLimit('步数用尽，补充要求尚未处理，请重新发送。');
      continue;
    }
    const calls = reply.toolCalls;
    if (!calls?.length) {
      if (!reply.text.trim()) throw new ModelError('模型未提供最终回答。');
      return { text: reply.text, model: reply.model,
        ...(reply.promptTokens !== undefined && { promptTokens: reply.promptTokens }), ...(measured ? { totalTokens: tokens } : {}) };
    }
    input.onToolStep?.();
    checkBudget();
    if (step === maxSteps || seen.size + calls.length > maxCalls) throw new LoopLimit('本轮工具调用超过上限，请缩小任务范围。');
    // 整批检查通过后才允许执行第一项，避免部分执行无效批次。
    for (const call of calls) {
      if (!call.id.trim() || seen.has(call.id) || !tools.some((t) => t.id === call.name)) {
        throw new ModelError('模型请求了无效或重复的工具调用。');
      }
      seen.add(call.id);
    }
    steps.push({ role: 'assistant', content: reply.text, toolCalls: calls });
    const batch = calls.map((call) => {
      let args: unknown;
      try { args = JSON.parse(call.arguments); } catch { args = null; }
      return { call, args };
    });
    async function invoke({ call, args }: typeof batch[number]) {
      signal.throwIfAborted();
      const emit = (event: ToolEvent) => {
        if (signal.aborted) return;
        if (event.phase === 'approval') onState?.('waiting_approval');
        if (event.phase === 'started') onState?.('calling_tool');
        input.onEvent?.({ ...event, callId: call.id });
      };
      const key = call.name + JSON.stringify(args, Object.keys(Object(args)).sort());
      const count = (attempts.get(key) ?? 0) + 1;
      const tool = catalog.get(call.name);
      if (changed() || count > 2 || (count > 1 && tool?.effects.writes)) {
        const result = { status: 'denied', summary: changed() ? '要求已变化，请重新判断' :
          '已跳过重复请求，请使用已有结果或调整参数' } as const;
        const title = tool?.title ?? '工具';
        emit({ id: call.name, title, phase: 'requested' });
        emit({ id: call.name, title, phase: 'failed', result });
        return result;
      }
      attempts.set(key, count);
      return catalog.execute(call.name, args, { core, signal, beforeStart: async (local) => {
        await checkpoint(local);
        if (changed()) throw new ModelError('要求已变化，请重新判断');
      } }, emit);
    }
    // 只对连续、明确独立且无需确认的读取分组，写入和有依赖的操作都是屏障。
    for (let i = 0; i < batch.length;) {
      await checkpoint();
      checkBudget();
      let end = i;
      while (maxTokens === undefined && end < batch.length && end - i < parallel) {
        const { call, args } = batch[end]!;
        if (!catalog.independent(call.name, args)) break;
        end++;
      }
      if (end === i) end++;
      const results = await Promise.all(batch.slice(i, end).map(invoke));
      signal.throwIfAborted();
      for (const result of results) {
        if (result.status === 'success') tokens += result.totalTokens ?? 0;
        else if (input.failureMode === 'stop') throw new ModelError(result.summary);
        steps.push({ role: 'tool', callId: batch[i++]!.call.id, content: feedback(result) });
      }
    }
  }
  throw new LoopLimit('本轮推理次数已达上限。');
}
