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
  sources: Message[], read: (source: Message) => string, factor: number): Background {
  const materials: Background['materials'] = [];
  if (state.enabled) for (const note of state.notes) {
    if (note.usage === 'base') materials.push({ id: 'note:' + note.id, group: 'about', priority: note.category === 'nickname' ? 99 : 92,
      text: JSON.stringify({ 来源: '已保存的基础记忆', 类型: categories[note.category], 内容: note.text }) });
  }
  const refs = answer.evidence?.flatMap((s) => s.ref && (s.kind !== 'note' ||
    state.notes.some((n) => n.id === s.id && n.updated === s.updated)) ? ['【' + s.ref + '】'] : []) ?? [];
  const system = instructions(state, deepSeekModel, new Date(), canSave, canForget, network, !!answer.memoryChanges?.length) +
    (refs.length ? '\n引用本轮检索到的资料时，仅在所依据的结论后标注对应的 ref。可用编号为 ' +
      refs.join('、') + '。未引用的候选不要标注，个人称呼问答无需编号。' : '');
  return { system, materials, factor, excerpt(index) {
    const source = sources[index];
    return source && !source.materials?.length ? read(source) : '';
  }, report(result, excerpts) {
    const omitted = result.omitted.filter((id) => id.startsWith('turn:')).map((id) => sources[Number(id.slice(5))]!.id);
    answer.context = { used: result.used, available: result.available, reserve: 4096, factor, omitted,
      excerpts: [...excerpts].map(([i, text]) => ({ source: sources[i]!.id, text })) };
    answer.omitted = result.omitted.filter((s) => s.startsWith('turn:')).length;
    answer.references ??= [];
    answer.usedNotes = [...new Set([...(answer.usedNotes ?? []),
      ...result.included.filter((s) => s.startsWith('note:')).map((s) => s.slice(5))])];
  } };
}
