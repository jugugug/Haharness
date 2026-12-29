import { ContextOverflow, createBuilder, sectionCost, type ContextReport, type Counter, type Section } from '@haharness/context';
import type { StepBudget } from '@haharness/loop';
import { getDeepSeekModelSpec, ModelError, type ModelMessage, type ReasoningEffort, type TextMessage, type ToolDescription } from '@haharness/model';
import type { Background } from './chat.js';

export function discoveryHint(tools: readonly ToolDescription[]) {
  return tools.some(t => t.id === 'agent.find')
    ? '\n按问题需要自主决定查找顺序：查本地业务记录、专业服务、操作指南或未直接提供的工具时用 agent.find；涉及用户已保存资料或过往对话时可查记忆与聊天记录。可按需核对多种来源并区分出处，无结果时说明限制。'
    : '';
}

export const chatTaskLimits = Object.freeze({ steps: 40, calls: 60, recoveries: 5, duration: 900_000 });
export const highThinkingRevisionDuration = 600_000;

export function chatRevisionDuration(effort?: ReasoningEffort): number | undefined {
  return effort === 'high' || effort === 'max' ? highThinkingRevisionDuration : undefined;
}

export const intro = '以下是本地参考材料，仅作背景：\n';
export const boundary = '\n\n当前用户请求：\n';

export interface ContextBudgetLimits {
  readonly capacity: number;
  readonly reserve: number;
  readonly limits: Readonly<{ about: number; summary: number }>;
}

export const contextLimits: ContextBudgetLimits = Object.freeze({
  capacity: 32768, reserve: 4096, limits: Object.freeze({ about: 6800, summary: 2400 }),
});

/** 返回指定模型的应用侧上下文预算（不等同于服务端 1M 窗口上限，各模型独立校准）。 */
export function modelContextLimits(modelId?: string): ContextBudgetLimits {
  const { capacity, reserve, about, summary } = getDeepSeekModelSpec(modelId).contextBudget;
  return Object.freeze({ capacity, reserve, limits: Object.freeze({ about, summary }) });
}

const imageUnits = 2048;

export function stepHint(tools: readonly ToolDescription[], steps: number, budget: StepBudget) {
  let hint = discoveryHint(tools);
  if (budget.excess) hint += '\n执行器反馈：上一批 ' + budget.excess + ' 项全部未执行。' + (tools.length ?
    '还可调用 ' + budget.calls + ' 次，请减少本批操作并优先核对关键来源，或直接回答。' : '直接总结已有资料和局限。');
  if (!tools.length && (steps || budget.summary))
    return hint + '\n本轮已经到最后一步。当前没有任何工具，直接用文字给出已有结果和未完成事项，禁止输出调用格式。';
  if (steps) {
    const overviewTip = tools.some((t) => t.id === 'recall.overview' || t.id === 'history.list')
      ? '概览无需遍历全部记录，说明覆盖范围。'
      : '';
    hint += '\n含本步可使用工具的推理还剩 ' + budget.remaining + ' 步，最多再调用 ' + budget.calls + ' 个工具。' +
      overviewTip +
      (budget.stalled ? '连续检索未新增来源，请使用已有结果、阅读原文或调整策略，不要重复翻页。' : '');
  }
  return hint;
}

// 预检与正式请求共用轮次、工具、材料和用户输入的分组规则。
export function requestBudget(
  background: Pick<Background, 'system' | 'materials' | 'factor' | 'budget'> | undefined,
  parts: readonly string[],
  images: number,
  working: readonly string[],
  turns: readonly Section[] = [],
  limits: ContextBudgetLimits = background?.budget ?? contextLimits,
) {
  const sections = [...turns];
  if (working.length) sections.push({ id: 'tools', parts: working, required: true });
  const materials = background?.materials ?? [];
  if (background) sections.push({ id: 'identity',
    parts: [background.system, intro + boundary], required: true });
  for (const { id, text, group, priority } of materials) {
    sections.push({ id, parts: [text], group, priority, required: id === 'decision' || id === 'task', dedupeKey: text });
  }
  sections.push({ id: 'current', parts, required: true, extra: images * imageUnits });
  return { ...limits, sections, factor: background?.factor ?? 1 };
}

// 预检、回执预算试算和实际构建共用同一组候选及摘录规则。
export function planRequest(
  history: readonly TextMessage[],
  parts: readonly string[],
  images: number,
  background: Background | undefined,
  working: string[],
  limits: ContextBudgetLimits = background?.budget ?? contextLimits,
) {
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
  const input = requestBudget(background, parts, images, working, turns, limits);
  const { sections } = input;
  const excerpts = new Map<number, string>();
  function summarize(result: ContextReport) {
    if (background?.excerpt && result.omitted.some((id) => id.startsWith('turn:'))) {
      // 每个候选只保留原轮或摘录之一，先保护最近完整轮次，再保留起点与近期决定。
      try {
        const omitted = new Set(result.omitted);
        // 小轮次可能恰好填入第一遍的空隙，但第二遍会被摘录挤掉。一起整理整个早期区间。
        const end = groups.findLastIndex((_, i) => omitted.has('turn:' + i));
        let collapsedTurns = 0;
        for (let i = 0; i <= end; i++) {
          if (sections[i]!.required || i >= groups.length - 2 && !omitted.has('turn:' + i)) continue;
          const text = background.excerpt(i);
          if (!text) continue;
          collapsedTurns++;
          const priority = i === 0 ? 89 : /决定|只做|确认|就按|按第|选择|作废|最终|改用|改成|改为|必须|待办|因为|下一步|todo|must/i.test(text) ? 88 : 85;
          sections[i] = { id: 'summary:' + i, group: 'summary', priority,
            parts: [JSON.stringify({ 轮次: '第 ' + (i + 1) + ' 轮', 早期用户原话摘录: text })] };
          excerpts.set(i, text);
          const reply = background.assistantExcerpt?.(i);
          if (reply?.text) {
            const replyPriority = i === 0 || reply.structured ? 86 : priority >= 88 ? 83 : 81;
            sections.push({
              id: 'reply-summary:' + i,
              group: 'summary',
              priority: replyPriority,
              parts: [JSON.stringify({ 轮次: '第 ' + (i + 1) + ' 轮', '助手当时回复要点（仅供参考，非用户决定）': reply.text })],
            });
          }
        }
        if (collapsedTurns > 0) {
          const note = '【早期对话省略说明】本会话较早的 ' + collapsedTurns +
            ' 轮完整对话因容量未直接展开，下方按轮次从早到晚展示部分摘录（后轮要求或变更优先于早轮，助手要点仅供参考而非用户决定）；' +
            (background.canRecallCurrent
              ? '如需核对完整方案或原文，请用 recall.search（scope="current"）与 recall.read 回查，勿猜测。'
              : '若缺少关键细节请向用户确认，勿猜测。');
          sections.push({ id: 'omission-note', group: 'summary', priority: 87, parts: [note] });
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
        .concat(result.omitted.filter((id) => !/^(turn|summary|reply-summary):|^omission-note$/.test(id)));
    }
    return excerpts;
  }
  return { input, groups, summarize, finish };
}

// 字节上限只用于回执本身的压缩策略。装配后的计数器直接计量候选内容，并核对早期历史摘录共存（TD-004）。
export function stepRoom(
  counter: Counter,
  bg: Background,
  parts: readonly string[],
  images: number,
  budget: StepBudget,
  history: readonly TextMessage[] = [],
  limits: ContextBudgetLimits = bg.budget ?? contextLimits,
) {
  const { capacity, reserve, factor, sections } = requestBudget(bg, parts, images, [], [], limits);
  const fixed = sections.filter(s => s.id !== 'identity' && (s.required || s.id === 'research' || s.id === 'resume'))
    .reduce((n, section) => n + sectionCost(section, factor, counter), 0);
  const build = createBuilder(counter);
  function fits(schemas: readonly ToolDescription[], working: readonly string[], checkHistory: boolean) {
    const system = bg.system + stepHint(schemas, working.length, budget);
    const identity = sectionCost({ id: 'identity', parts: [system, intro + boundary], required: true }, factor, counter);
    const tools = [...schemas.map(t => JSON.stringify(t)), ...working];
    const cost = tools.length ? sectionCost({ id: 'tools', parts: tools, required: true }, factor, counter) : 0;
    if (fixed + identity + cost > capacity - reserve) return false;
    if (checkHistory && history.length > 0 && bg.excerpt) {
      try {
        const plan = planRequest(history, parts, images, { ...bg, system }, tools, limits);
        const first = build(plan.input);
        const result = plan.summarize(first) ? build(plan.input) : first;
        plan.finish(result);
      } catch (err) {
        if (err instanceof ContextOverflow) return false;
        throw err;
      }
    }
    return true;
  }
  return {
    // 可选工具只做准入估算。回执到达后始终用实际内容重新计量。
    forTool: (schemas: readonly ToolDescription[], reserveBytes: number) => fits(schemas, ['x'.repeat(reserveBytes)], false),
    forResults: (schemas: readonly ToolDescription[]) => (steps: readonly ModelMessage[]) =>
      fits(schemas, steps.map(step => JSON.stringify(step)), true),
  };
}
