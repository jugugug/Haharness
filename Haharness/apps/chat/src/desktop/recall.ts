import { compactTask, normalizeTasks } from '@haharness/ability';
import { deepSeekModel } from '@haharness/model';
import { instructions } from './instructions.js';
import { categories } from './protocol.js';
import type { Background } from '../chat.js';
import type { Message, NotebookState, Thread } from './protocol.js';

export function historyCandidates(threads: Thread[], excluded: Set<string>, useNotes: boolean) {
  const candidates = [];
  for (const thread of threads) {
    for (let i = 0; i < thread.messages.length; i += 2) {
      const q = thread.messages[i]!, a = thread.messages[i + 1]!;
      // 后续回答也可能复述文件内容，整段派生历史只留在本会话。
      if (q.materials?.length || a.detached || a.localOnly) continue;
      if (a.status !== 'complete' || a.privateTurn || a.memoryEvent || excluded.has(q.id)) continue;
      // 排除的首条问题可能也出现在自动标题中。
      const title = excluded.has(thread.messages[0]!.id) || thread.messages[1]?.privateTurn || thread.messages[1]?.memoryEvent ? '' : thread.title;
      const response = excluded.has(a.id) || (!useNotes && a.usedNotes?.length) ? '' : a.content;
      candidates.push({ id: q.id, scope: thread.id, updated: q.updated, title,
        text: q.content + '\n' + response, q, response });
    }
  }
  return candidates;
}

export function chatBackground(state: NotebookState, answer: Message, canSave: boolean, canForget: boolean, network: boolean,
  sources: Message[], read: (source: Message) => string, factor: number, eligible: [Message, Message][] = []): Background {
  const materials: Background['materials'] = [];
  if (state.enabled) for (const note of state.notes) {
    if (note.usage === 'base') materials.push({ id: 'note:' + note.id, group: 'about', priority: note.category === 'nickname' ? 99 : 92,
      text: JSON.stringify({ 来源: '已保存的基础记忆', 类型: categories[note.category], 内容: note.text }) });
  }
  const decision = eligible.flat().find((m) => m.decision);
  if (decision) materials.push({ id: 'decision', group: 'focus', priority: 100,
    text: JSON.stringify({ 用户固定的本会话决定: decision.decision, 摘自: decision.role }) });
  const previous = eligible.at(-1)?.[1];
  const previousTask = normalizeTasks(previous?.run?.tasks, previous?.run?.plans, previous?.run?.planRevision ?? 0).at(-1);
  if (previousTask && previousTask.revision === (previous?.run?.applied ?? 0) && previousTask.status !== 'cancelled') {
    materials.push({ id: 'plan', group: 'work', priority: 89,
      text: JSON.stringify({ 上轮任务清单仅供衔接: compactTask(previousTask), 注意: '进度由模型更新，未完成项不会自动执行。' }) });
  }
  const refs = answer.evidence?.flatMap((s) => s.ref && (s.kind !== 'note' ||
    state.notes.some((n) => n.id === s.id && n.updated === s.updated)) ? ['【' + s.ref + '】'] : []) ?? [];
  const system = instructions(state, deepSeekModel, new Date(), canSave, canForget, network, !!answer.memoryChanges?.length) +
    (answer.memoryChanges?.some((m) => m.label === '已删除记忆') ?
      '\n本轮遗忘已执行。对该操作只回复“已删除这条个人记忆。”，禁止写出对象、称呼、引号内原文或来源编号。若还有其他任务请继续。' : '') +
    (answer.additions?.length ? '\n本轮任务已修订。以末条补充为准，保留不冲突的要求。旧清单可能已过期，复用已有结果，不重复已生效的操作。' : '') +
    (refs.length ? '\n引用本轮检索到的资料时，仅在所依据的结论后标注对应的 ref。可用编号为 ' +
      refs.join('、') + '。未引用的候选不要标注，个人称呼问答无需编号。' : '');
  return { system, materials, factor, excerpt(index) {
    const source = sources[index];
    return source && !source.materials?.length ? read(source) : '';
  }, report(result, excerpts) {
    const omitted = result.omitted.filter((id) => id.startsWith('turn:')).map((id) => sources[Number(id.slice(5))]!.id);
    answer.context = { ...(decision && result.included.includes('decision') && { decision: decision.id }),
      ...(result.included.includes('plan') && { plan: true }), used: result.used, available: result.available, reserve: 4096, factor, omitted,
      excerpts: [...excerpts].map(([i, text]) => ({ source: sources[i]!.id, text })) };
    answer.omitted = result.omitted.filter((s) => s.startsWith('turn:')).length;
    answer.references ??= [];
    answer.usedNotes = [...new Set([...(answer.usedNotes ?? []),
      ...result.included.filter((s) => s.startsWith('note:')).map((s) => s.slice(5))])];
  } };
}
