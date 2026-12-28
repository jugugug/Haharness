import { modelContextLimits } from '../budget.js';
import { compactTask, normalizeTasks } from '@haharness/ability';
import { deepSeekModel } from '@haharness/model';
import { instructions } from './instructions.js';
import { ABOUT_PROFILE_ID, selectAboutMemories } from '@haharness/memory';
import { historyQuestion, revisionsOf } from './protocol.js';
import type { Background } from '../chat.js';
import type { Message, NotebookState, Thread } from './protocol.js';

export function hasLocalFileDerivation(q: Message, a: Message): boolean {
  return !!a.localOnly || !!q.materials?.some((m) => !m.message) ||
    revisionsOf(a).some((r) => !!r.materials?.some((m) => !m.message) || !!r.beforeDetached);
}

export function historyCandidates(threads: Thread[], excluded: Set<string>, useNotes: boolean) {
  const candidates = [];
  for (const thread of threads) {
    for (let i = 0; i < thread.messages.length; i += 2) {
      const q = thread.messages[i]!, a = thread.messages[i + 1]!;
      // 后续回答也可能复述文件内容，整段派生历史只留在本会话。
      if (q.materials?.length || revisionsOf(a).some((r) => r.materials?.length || r.beforeDetached) || a.detached || a.localOnly) continue;
      if (a.status !== 'complete' || a.privateTurn || a.memoryEvent || excluded.has(q.id)) continue;
      // 排除的首条问题可能也出现在自动标题中。
      const title = excluded.has(thread.messages[0]!.id) || thread.messages[1]?.privateTurn || thread.messages[1]?.memoryEvent ? '' : thread.title;
      const response = excluded.has(a.id) || (!useNotes && a.usedNotes?.length) ? '' : a.content;
      const asked = historyQuestion(q.content, a);
      candidates.push({ id: q.id, scope: thread.id, updated: q.updated, title,
        text: asked + '\n' + response, q: asked === q.content ? q : { ...q, content: asked }, response });
    }
  }
  return candidates;
}

export interface UnfinishedTurn {
  status: string;
  question: string;
  partial: string;
}

export interface ChatBackgroundOptions {
  hasAttachments?: boolean;
  hasReusableImages?: boolean;
  hasUnfinishedRecall?: boolean;
  hasTask?: boolean;
  readAssistant?: (reply: Message) => { text: string; structured: boolean };
}

export function chatBackground(state: NotebookState, answer: Message, tools: ReadonlySet<string>, network: boolean,
  sources: Message[], read: (source: Message) => string, factor: number, eligible: [Message, Message][] = [],
  unfinished?: UnfinishedTurn, model: string = deepSeekModel, nativeVision = true,
  onAboutVisibility?: (complete: boolean) => void, options: ChatBackgroundOptions = {}): Background {
  const budget = modelContextLimits(model);
  const aboutSelection = selectAboutMemories(state, budget.limits.about, factor);
  const materials: Background['materials'] = aboutSelection.text
    ? [{ id: ABOUT_PROFILE_ID, group: 'about', priority: 99, text: aboutSelection.text }]
    : [];
  const decision = eligible.flat().find((m) => m.decision);
  if (decision) materials.push({ id: 'decision', group: 'focus', priority: 100,
    text: JSON.stringify({ 用户固定的本会话决定: decision.decision, 摘自: decision.role }) });
  const previous = eligible.at(-1)?.[1];
  const previousTask = normalizeTasks(previous?.run?.tasks, previous?.run?.plans, previous?.run?.planRevision ?? 0).at(-1);
  if (!options.hasTask && previousTask && previousTask.revision === (previous?.run?.applied ?? 0) && previousTask.status !== 'cancelled') {
    materials.push({ id: 'plan', group: 'work', priority: 89,
      text: JSON.stringify({ 上轮任务清单仅供衔接: compactTask(previousTask), 注意: '进度由模型更新，未完成项不会自动执行。' }) });
  }
  if (unfinished) {
    materials.push({ id: 'unfinished', group: 'work', priority: 95,
      text: JSON.stringify({
        最近未完成的本会话问答仅供按需接续: {
          状态: unfinished.status,
          原提问: unfinished.question,
          ...(unfinished.partial && { 已输出片段: unfinished.partial }),
          说明: '仅作参考，不授予旧联网、写入或已失效资料权限；若用户是在要求接着写，请直接自然接续；若用户另有新问题，以当前问题为准。',
        },
      }) });
  }
  const refs = answer.evidence?.flatMap((s) => s.ref && (s.kind !== 'note' ||
    state.notes.some((n) => n.id === s.id && n.updated === s.updated)) ? ['【' + s.ref + '】'] : []) ?? [];
  const revs = revisionsOf(answer);
  const hasRevisions = revs.length > 0;
  const hasVisibleDraft = revs.some((r) => !r.beforeDetached && !!r.before?.trim());
  const revisionNote = hasRevisions
    ? '\n本轮任务已修订并重新分配预算：以最新追加要求为准，保留不冲突的原要求，不重复已生效的操作，区分沿用已有来源与重新查询。' +
      (hasVisibleDraft ? '标注“已向用户展示的上一版未完成回答”的部分是被中断的旧稿（非最终回答），若用户要求保留开头、修改某段或调整风格，直接准确使用该可见片段。' : '') +
      (options.hasTask ? '旧清单可能已过期，先判断已有结果是否足够，再决定更新步骤或取消重建。' : '')
    : '';
  const system = instructions(state, model, new Date(), tools, network, {
    changed: !!answer.memoryChanges?.length,
    nativeVision,
    aboutTruncated: aboutSelection.truncated,
    hasAttachments: !!options.hasAttachments,
    hasReusableImages: !!options.hasReusableImages,
    hasCurrentRecall: eligible.length > 0 || !!unfinished || !!options.hasUnfinishedRecall,
  }) +
    (answer.memoryChanges?.some((m) => m.forgotten || m.label.includes('删除') || m.label.includes('移除')) ?
      '\n本轮遗忘已执行。对该操作只回复“已删除这条个人记忆。”，禁止写出对象、称呼、引号内原文或来源编号。若还有其他任务请继续。' : '') +
    revisionNote +
    (refs.length ? '\n引用本轮检索到的资料时，仅在所依据的结论后标注对应的 ref（可用编号：' +
      refs.join('、') + '）；未引用的候选不要标注，个人称呼问答无需编号。' : '');
  return { system, materials, budget, factor,
    canRecallCurrent: tools.has('recall.search') && tools.has('recall.read'),
    excerpt(index) {
      const source = sources[index];
      return source && !source.materials?.length ? read(source) : '';
    },
    assistantExcerpt(index) {
      const pair = eligible[index];
      if (!pair || !options.readAssistant) return undefined;
      const [q, a] = pair;
      if (q.materials?.length || hasLocalFileDerivation(q, a) || a.detached || a.privateTurn || a.memoryEvent) return undefined;
      return options.readAssistant(a);
    },
    report(result, excerpts) {
    const omitted = result.omitted.filter((id) => id.startsWith('turn:')).map((id) => sources[Number(id.slice(5))]!.id);
    answer.context = { ...(decision && result.included.includes('decision') && { decision: decision.id }),
      ...(result.included.includes('plan') && { plan: true }), used: result.used, available: result.available, reserve: budget.reserve, factor, omitted,
      excerpts: [...excerpts].map(([i, text]) => ({ source: sources[i]!.id, text })) };
    answer.omitted = result.omitted.filter((s) => s.startsWith('turn:')).length;
    answer.references ??= [];
    const hasAbout = state.enabled && state.about.trim().length > 0;
    onAboutVisibility?.(!hasAbout || (!aboutSelection.truncated && result.included.includes(ABOUT_PROFILE_ID)));
    answer.usedNotes = [...new Set([...(answer.usedNotes ?? []),
      ...result.included.filter((s) => s.startsWith('note:') || s === ABOUT_PROFILE_ID)
        .map((s) => s.startsWith('note:') ? s.slice(5) : s)])];
  } };
}
