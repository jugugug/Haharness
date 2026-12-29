import { runLoop, type LoopInput } from '@haharness/loop';
import { buildContext, createBuilder, ContextOverflow, type ContextReport } from '@haharness/context';
import type { RunContext } from '@haharness/hacore';
import { generateText, ModelError, type GenerateTextInput, type TextMessage, type ToolDescription } from '@haharness/model';

import { chatRevisionDuration, chatTaskLimits, intro, boundary, planRequest, stepHint, type ContextBudgetLimits } from './budget.js';
export { discoveryHint, planRequest } from './budget.js';

type Options = Omit<GenerateTextInput, 'messages'>;

export interface Background {
  system: string;
  materials: { id: string; text: string; group: string; priority: number }[];
  budget?: ContextBudgetLimits;
  fallback?: () => boolean;
  factor?: number;
  excerpt?: (index: number) => string;
  assistantExcerpt?: (index: number) => { text: string; structured?: boolean } | undefined;
  canRecallCurrent?: boolean;
  report: (result: ContextReport, excerpts: Map<number, string>) => void;
}

// 应用预算，不代表服务商的窗口上限。只裁剪完整问答，不影响保存的历史。
export async function generateReply(core: RunContext, history: readonly TextMessage[],
  current: readonly TextMessage[], options: Options, background?: Background | ((tools?: readonly ToolDescription[]) => Background),
  agent?: Pick<LoopInput, 'model' | 'thinking' | 'reasoningEffort' | 'onThinking' | 'catalog' | 'onEvent' | 'onToolStep' | 'selectTools' | 'projectSteps' | 'onSteps' |
    'resources' | 'maxDuration' | 'onRevision' | 'onRecovery' | 'onTrace' | 'recover' | 'checkpoint' | 'revisionSignal' | 'revision' | 'onState' | 'onRequest'>) {
  const read = (tools?: readonly ToolDescription[]) => typeof background === 'function' ? background(tools) : background;
  if (agent && core.has(runLoop)) {
    const maxDuration = agent.maxDuration ?? chatRevisionDuration(agent.reasoningEffort);
    return core.run(runLoop, {
      replanExcess: true,
      taskLimits: chatTaskLimits,
      ...agent, ...options,
      ...(maxDuration !== undefined && { maxDuration }),
      signal: options.signal ?? new AbortController().signal, messages: [],
      prepare: (context, tools, steps, budget) => {
        const original = read(tools);
        const last = original && { ...original, system: original.system + stepHint(tools, steps.length, budget) };
        return prepare(context, history, current, last, [...tools, ...steps].map((item) => JSON.stringify(item)));
      },
    });
  }
  const messages = await prepare(core, history, current, read(), []);
  return core.run(generateText, { ...options, messages });
}

async function prepare(core: RunContext, history: readonly TextMessage[], current: readonly TextMessage[],
  background: Background | undefined, working: string[]): Promise<TextMessage[]> {
  const plan = planRequest(history, current.map(m => m.content),
    current.reduce((n, m) => n + (m.images?.length ?? 0), 0), background, working, background?.budget);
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
      const omissionNote = sections.find((s) => s.id === 'omission-note');
      if (omissionNote && included.has(omissionNote.id)) {
        context.push({ id: omissionNote.id, text: omissionNote.parts[0]!, group: 'summary', priority: 0 });
      }
      const summaryItems: { order: number; sub: number; id: string; text: string }[] = [];
      for (const [i] of excerpts) {
        summaryItems.push({ order: i, sub: 0, id: 'summary:' + i, text: sections[i]!.parts[0]! });
      }
      for (const section of sections) {
        if (section.id.startsWith('reply-summary:') && included.has(section.id)) {
          const idx = Number(section.id.slice('reply-summary:'.length));
          summaryItems.push({ order: idx, sub: 1, id: section.id, text: section.parts[0]! });
        }
      }
      summaryItems.sort((a, b) => a.order - b.order || a.sub - b.sub);
      for (const item of summaryItems) {
        context.push({ id: item.id, text: item.text, group: 'summary', priority: 0 });
      }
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
