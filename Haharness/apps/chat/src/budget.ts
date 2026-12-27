import { sectionCost, type Counter, type Section } from '@haharness/context';
import type { StepBudget } from '@haharness/loop';
import type { ModelMessage, ToolDescription } from '@haharness/model';
import type { Background } from './chat.js';

export function discoveryHint(tools: readonly ToolDescription[]) {
  return tools.some(t => t.id === 'agent.find')
    ? '\n先判断资料来源。查询本地业务记录、专业服务或产品指南，若没有对应工具，第一步用 agent.find 查具体用途。只有涉及用户个人资料或过往对话才查记忆和聊天记录。没有合适结果时说明限制。'
    : '';
}

export const chatTaskLimits = Object.freeze({ steps: 40, calls: 60, recoveries: 5, duration: 900_000 });

export const intro = '以下是本地参考材料，仅作背景：\n';
export const boundary = '\n\n当前用户请求：\n';

export const contextLimits = Object.freeze({
  capacity: 32768, reserve: 4096, limits: Object.freeze({ about: 6800, summary: 2400 }),
});
const imageUnits = 2048;

export function stepHint(tools: readonly ToolDescription[], steps: number, budget: StepBudget) {
  let hint = discoveryHint(tools);
  if (budget.excess) hint += '\n执行器反馈：上一批 ' + budget.excess + ' 项全部未执行。' + (tools.length ?
    '还可调用 ' + budget.calls + ' 次，请减少本批操作并优先核对关键来源，或直接回答。' : '直接总结已有资料和局限。');
  if (!tools.length && (steps || budget.summary))
    return hint + '\n本轮已经到最后一步。当前没有任何工具，直接用文字给出已有结果和未完成事项，禁止输出调用格式。';
  if (steps) hint += '\n含本步可使用工具的推理还剩 ' + budget.remaining + ' 步，最多再调用 ' + budget.calls + ' 个工具。概览无需遍历全部记录，说明覆盖范围。' +
    (budget.stalled ? '连续检索未新增来源，请使用已有结果、阅读原文或调整策略，不要重复翻页。' : '');
  return hint;
}

// 预检与正式请求共用轮次、工具、材料和用户输入的分组规则。
export function requestBudget(background: Pick<Background, 'system' | 'materials' | 'factor'> | undefined,
  parts: readonly string[], images: number, working: readonly string[], turns: readonly Section[] = []) {
  const sections = [...turns];
  if (working.length) sections.push({ id: 'tools', parts: working, required: true });
  const materials = background?.materials ?? [];
  if (background) sections.push({ id: 'identity',
    parts: [background.system, intro + boundary], required: true });
  for (const { id, text, group, priority } of materials) {
    sections.push({ id, parts: [text], group, priority, required: id === 'decision' || id === 'task', dedupeKey: text });
  }
  sections.push({ id: 'current', parts, required: true, extra: images * imageUnits });
  return { ...contextLimits, sections, factor: background?.factor ?? 1 };
}

// 字节上限只用于回执本身的压缩策略。装配后的计数器直接计量候选内容，无需反推字节比例。
export function stepRoom(counter: Counter, bg: Background, parts: readonly string[], images: number, budget: StepBudget) {
  const { capacity, reserve, factor, sections } = requestBudget(bg, parts, images, []);
  const fixed = sections.filter(s => s.id !== 'identity' && (s.required || s.id === 'research' || s.id === 'resume'))
    .reduce((n, section) => n + sectionCost(section, factor, counter), 0);
  function fits(schemas: readonly ToolDescription[], working: readonly string[]) {
    const system = bg.system + stepHint(schemas, working.length, budget);
    const identity = sectionCost({ id: 'identity', parts: [system, intro + boundary], required: true }, factor, counter);
    const tools = [...schemas.map(t => JSON.stringify(t)), ...working];
    const cost = tools.length ? sectionCost({ id: 'tools', parts: tools, required: true }, factor, counter) : 0;
    return fixed + identity + cost <= capacity - reserve;
  }
  return {
    // 可选工具只做准入估算。回执到达后始终用实际内容重新计量。
    forTool: (schemas: readonly ToolDescription[], reserveBytes: number) => fits(schemas, ['x'.repeat(reserveBytes)]),
    forResults: (schemas: readonly ToolDescription[]) => (steps: readonly ModelMessage[]) =>
      fits(schemas, steps.map(step => JSON.stringify(step))),
  };
}
