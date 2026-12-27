import { runLoop, type LoopInput } from '@haharness/loop';
import { buildContext, createBuilder, ContextOverflow, type ContextReport, type Section } from '@haharness/context';
import type { RunContext } from '@haharness/hacore';
import { generateText, ModelError, type GenerateTextInput, type TextMessage } from '@haharness/model';

import { chatTaskLimits, intro, boundary, requestBudget, stepHint } from './budget.js';
export { discoveryHint } from './budget.js';

type Options = Omit<GenerateTextInput, 'messages'>;

export interface Background {
  system: string;
  materials: { id: string; text: string; group: string; priority: number }[];
  fallback?: () => boolean;
  factor?: number;
  excerpt?: (index: number) => string;
  report: (result: ContextReport, excerpts: Map<number, string>) => void;
}

// 应用预算，不代表服务商的窗口上限。只裁剪完整问答，不影响保存的历史。
export async function generateReply(core: RunContext, history: readonly TextMessage[],
  current: readonly TextMessage[], options: Options, background?: Background | (() => Background),
  agent?: Pick<LoopInput, 'thinking' | 'onThinking' | 'catalog' | 'onEvent' | 'onToolStep' | 'selectTools' | 'projectSteps' | 'onSteps' |
    'resources' | 'onRevision' | 'onRecovery' | 'onTrace' | 'recover' | 'checkpoint' | 'revisionSignal' | 'revision' | 'onState' | 'onRequest'>) {
  const read = () => typeof background === 'function' ? background() : background;
  if (agent && core.has(runLoop)) {
    return core.run(runLoop, {
      replanExcess: true,
      taskLimits: chatTaskLimits,
      ...agent, ...options, signal: options.signal ?? new AbortController().signal, messages: [],
      prepare: (context, tools, steps, budget) => {
        const original = read();
        const last = original && { ...original, system: original.system + stepHint(tools, steps.length, budget) };
        return prepare(context, history, current, last, [...tools, ...steps].map((item) => JSON.stringify(item)));
      },
    });
  }
  const messages = await prepare(core, history, current, read(), []);
  return core.run(generateText, { ...options, messages });
}

// 预检和实际构建使用同一组候选及摘录规则。调用方只选择同步或异步构建方式。
export function planRequest(history: readonly TextMessage[], parts: readonly string[], images: number,
  background: Background | undefined, working: string[]) {
  const groups: TextMessage[][] = [];
  for (const message of history) {
    const last = groups.at(-1);
    if (message.role === 'assistant' && last?.length === 1 && last[0]?.role === 'user') last.push(message);
    else groups.push([message]);
  }
  const turns: Section[] = groups.map((group, index) => ({
    id: 'turn:' + index, parts: group.map((m) => m.content), priority: index >= groups.length - 2 ? 90 : 80,
    required: group.some((m) => m.role === 'system'),
  }));
  const input = requestBudget(background, parts, images, working, turns);
  const { sections } = input;
  const excerpts = new Map<number, string>();
  function summarize(result: ContextReport) {
    if (background?.excerpt && result.omitted.some((id) => id.startsWith('turn:'))) {
      // 每个候选只保留原轮或摘录之一，先保护最近完整轮次，再保留起点与近期决定。
      try {
        const omitted = new Set(result.omitted);
        // 小轮次可能恰好填入第一遍的空隙，但第二遍会被摘录挤掉。一起整理整个早期区间。
        const end = groups.findLastIndex((_, i) => omitted.has('turn:' + i));
        for (let i = 0; i <= end; i++) {
          if (sections[i]!.required || i >= groups.length - 2 && !omitted.has('turn:' + i)) continue;
          const text = background.excerpt(i);
          if (!text) continue;
          const priority = i === 0 ? 89 : /决定|只做|确认|就按|按第|选择|作废|最终|改用|改成|改为|必须|待办|因为|下一步|todo|must/i.test(text) ? 88 : 85;
          sections[i] = { id: 'summary:' + i, group: 'summary', priority,
            parts: [JSON.stringify({ 早期用户原话摘录: text })] };
          excerpts.set(i, text);
        }
      } catch { throw new ModelError('整理早期对话失败，请缩小范围或新建对话。'); }
    }
    return excerpts.size > 0;
  }
  function finish(result: ContextReport) {
    if (excerpts.size) {
      const kept = new Set(result.included);
      for (const i of excerpts.keys()) if (!kept.has('summary:' + i)) excerpts.delete(i);
      if (!excerpts.size) throw new ContextOverflow('摘要超出上下文预算，请缩小材料范围或新建对话。');
      result.omitted = groups.flatMap((_, i) => kept.has('turn:' + i) ? [] : ['turn:' + i])
        .concat(result.omitted.filter((id) => !/^(turn|summary):/.test(id)));
    }
    return excerpts;
  }
  return { input, groups, summarize, finish };
}

async function prepare(core: RunContext, history: readonly TextMessage[], current: readonly TextMessage[],
  background: Background | undefined, working: string[]): Promise<TextMessage[]> {
  const plan = planRequest(history, current.map(m => m.content),
    current.reduce((n, m) => n + (m.images?.length ?? 0), 0), background, working);
  const { groups, input } = plan;
  const { sections } = input;
  const materials = background?.materials ?? [];
  const build = () => core.has(buildContext) ? core.run(buildContext, input) : createBuilder()(input);
  try {
    const first = await build();
    const result = plan.summarize(first) ? await build() : first;
    const excerpts = plan.finish(result);
    const included = new Set(result.included);
    const messages: TextMessage[] = [];
    const context = materials.filter((m) => included.has(m.id));
    if (background) {
      messages.push({ role: 'system', content: background.system });
      background.report(result, excerpts);
      for (const [i] of excerpts) context.push({ id: 'summary:' + i,
        text: sections[i]!.parts[0]!, group: 'summary', priority: 0 });
    }
    groups.forEach((group, i) => { if (included.has('turn:' + i)) messages.push(...group); });
    const [question, ...rest] = current;
    if (question) messages.push(context.length ? { ...question,
      content: intro + context.map((m) => m.text).join('\n') + boundary + question.content } : question, ...rest);
    return messages;
  } catch (error) {
    if (error instanceof ContextOverflow && background?.fallback?.())
      return prepare(core, history, current, background, working);
    if (error instanceof ContextOverflow) throw new ModelError(error.message, 'CONTEXT_OVERFLOW');
    throw error;
  }
}

export function createChat(core: RunContext, initial: readonly TextMessage[] = []) {
  const history = [...initial];
  return async function ask(question: string, options: Options = {}) {
    const user: TextMessage = { role: 'user', content: question.trim() };
    if (!user.content) throw new TypeError('问题不能为空。');
    const reply = await generateReply(core, history, [user], options);
    history.push(user, { role: 'assistant', content: reply.text });
    return reply;
  };
}
