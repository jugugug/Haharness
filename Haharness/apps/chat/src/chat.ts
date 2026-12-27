import { runLoop, type LoopInput } from '@haharness/loop';
import { buildContext, createBuilder, ContextOverflow, type ContextReport, type Section } from '@haharness/context';
import type { RunContext } from '@haharness/hacore';
import { generateText, ModelError, type GenerateTextInput, type TextMessage, type ToolDescription } from '@haharness/model';

export function discoveryHint(tools: readonly ToolDescription[]) {
  return tools.some(t => t.id === 'agent.find')
    ? '\n先判断资料来源。查询本地业务记录、专业服务或产品指南，若没有对应工具，第一步用 agent.find 查具体用途。只有涉及用户个人资料或过往对话才查记忆和聊天记录。没有合适结果时说明限制。'
    : '';
}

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
      taskLimits: { steps: 40, calls: 60, recoveries: 5, duration: 900_000 },
      ...agent, ...options, signal: options.signal ?? new AbortController().signal, messages: [],
      prepare: (context, tools, steps, budget) => {
        const original = read();
        const source = original && { ...original, system: original.system + discoveryHint(tools) };
        const bg = source && budget.excess ? { ...source, system: source.system +
          '\n执行器反馈：上一批 ' + budget.excess + ' 项全部未执行。' + (tools.length ?
            '还可调用 ' + budget.calls + ' 次，请减少本批操作并优先核对关键来源，或直接回答。' : '直接总结已有资料和局限。') } : source;
        const last = !tools.length && (steps.length || budget.summary) && bg ? { ...bg,
          system: bg.system + '\n本轮已经到最后一步。当前没有任何工具，直接用文字给出已有结果和未完成事项，禁止输出调用格式。' } :
          bg && steps.length ? { ...bg, system: bg.system +
            '\n含本步可使用工具的推理还剩 ' + budget.remaining + ' 步，最多再调用 ' + budget.calls + ' 个工具。概览无需遍历全部记录，说明覆盖范围。' +
            (budget.stalled ? '连续检索未新增来源，请使用已有结果、阅读原文或调整策略，不要重复翻页。' : '') } : bg;
        return prepare(context, history, current, last, [...tools, ...steps].map((item) => JSON.stringify(item)));
      },
    });
  }
  const messages = await prepare(core, history, current, read(), []);
  return core.run(generateText, { ...options, messages });
}

async function prepare(core: RunContext, history: readonly TextMessage[], current: readonly TextMessage[],
  background: Background | undefined, working: string[]): Promise<TextMessage[]> {
  const groups: TextMessage[][] = [];
  for (const message of history) {
    const last = groups.at(-1);
    if (message.role === 'assistant' && last?.length === 1 && last[0]?.role === 'user') last.push(message);
    else groups.push([message]);
  }
  const sections: Section[] = groups.map((group, index) => ({
    id: 'turn:' + index, parts: group.map((m) => m.content), priority: index >= groups.length - 2 ? 90 : 80,
    required: group.some((m) => m.role === 'system'),
  }));
  if (working.length) sections.push({ id: 'tools', parts: working, required: true });
  const materials = background?.materials ?? [];
  const intro = '以下是本地参考材料，仅作背景：\n';
  const boundary = '\n\n当前用户请求：\n';
  if (background) sections.push({ id: 'identity',
    parts: [background.system, intro + boundary], required: true });
  for (const { id, text, group, priority } of materials) {
    sections.push({ id, parts: [text], group, priority, required: id === 'decision' || id === 'task', dedupeKey: text });
  }
  sections.push({ id: 'current', parts: current.map((m) => m.content), required: true,
    extra: current.reduce((n, m) => n + (m.images?.length ?? 0) * 2048, 0) });
  const factor = background?.factor ?? 1;
  const input = { capacity: 32768, reserve: 4096, sections,
    limits: { about: 6800, summary: 2400 }, factor };
  const build = () => core.has(buildContext) ? core.run(buildContext, input) : createBuilder()(input);
  try {
    let result = await build();
    const excerpts = new Map<number, string>();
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
      if (excerpts.size) {
        result = await build();
        const kept = new Set(result.included);
        for (const i of excerpts.keys()) if (!kept.has('summary:' + i)) excerpts.delete(i);
        if (!excerpts.size) throw new ModelError('摘要超出上下文预算，请缩小材料范围或新建对话。');
        result.omitted = groups.flatMap((_, i) => kept.has('turn:' + i) ? [] : ['turn:' + i])
          .concat(result.omitted.filter((id) => !/^(turn|summary):/.test(id)));
      }
    }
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
