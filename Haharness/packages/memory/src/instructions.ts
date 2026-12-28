import { categories, type Note, type NotebookState } from './personal.js';

const encoder = new TextEncoder();

export const DEFAULT_ABOUT_BUDGET = 6800;

export function aboutPriority(note: Note): number {
  const manualBoost = note.origin === 'manual' ? 1 : 0;
  switch (note.category) {
    case 'nickname': return 99;
    case 'identity': return 95 + manualBoost;
    case 'preference': return 93 + manualBoost;
    default: return 91 + manualBoost;
  }
}

export function formatAboutMaterial(note: Note) {
  return JSON.stringify({
    来源: '关于你（已保存的个人背景）',
    类型: categories[note.category],
    ...(note.origin === 'manual' && { 维护方式: '用户手动填写' }),
    内容: note.text,
  });
}

export function aboutMemories(state: NotebookState) {
  if (!state.enabled) return [];
  // 同优先级下，Context 按后排优先（b.index - a.index），故按 updated 升序排列使较新条目更优先。
  const sorted = state.notes
    .filter((note) => note.section === 'about')
    .sort((a, b) => a.updated - b.updated);
  return sorted.map((note) => ({
    id: 'note:' + note.id,
    group: 'about',
    priority: aboutPriority(note),
    text: formatAboutMaterial(note),
  }));
}

export const baseMemories = aboutMemories;

export interface AboutSelection {
  included: Note[];
  omitted: Note[];
  used: number;
  limit: number;
}

/**
 * 与 Context 分组预算采用完全一致的估算与排序逻辑，用于预览与容量提示：
 * 首选称呼最高优先级，其次个人背景、长期偏好、其他（同类中用户手改和最近更新更优先）。
 */
export function selectAboutMemories(state: NotebookState, limit = DEFAULT_ABOUT_BUDGET): AboutSelection {
  if (!state.enabled) return { included: [], omitted: [], used: 0, limit };
  const sorted = state.notes
    .filter((note) => note.section === 'about')
    .sort((a, b) => a.updated - b.updated);
  const ranked = sorted.map((note, index) => {
    const text = formatAboutMaterial(note);
    const cost = encoder.encode(text).length + 8;
    return { note, index, priority: aboutPriority(note), cost, key: text };
  }).sort((a, b) => b.priority - a.priority || b.index - a.index);
  const selectedIds = new Set<string>();
  const seenKeys = new Set<string>();
  let used = 0;
  for (const item of ranked) {
    if (seenKeys.has(item.key)) continue;
    if (used + item.cost > limit) continue;
    used += item.cost;
    seenKeys.add(item.key);
    selectedIds.add(item.note.id);
  }
  const included: Note[] = [];
  const omitted: Note[] = [];
  for (const item of ranked) {
    (selectedIds.has(item.note.id) ? included : omitted).push(item.note);
  }
  return { included, omitted, used, limit };
}

export function memoryInstructions(state: NotebookState, canSave: boolean, canForget: boolean, changed = false) {
  const memoryCount = state.notes.filter((n) => n.section === 'memory').length;
  const aboutSelection = state.enabled ? selectAboutMemories(state) : undefined;
  const hasLookup = state.enabled && (memoryCount > 0 || (aboutSelection?.omitted.length ?? 0) > 0);
  const aboutCount = state.notes.filter((n) => n.section === 'about').length;
  return [
    state.enabled
      ? '「关于你（已保存的个人背景）」已随对话默认提供，称呼、身份和偏好可直接使用，无需重复查找或写入；「记忆」全部按需查阅。自定义指令仅用户维护。'
      : '个人记忆已关闭，不能读写。仅依可见信息回答身份问题，无依据时明确说无法确认，不猜测或虚构。',
    hasLookup
      ? '记忆库还有未随消息提供的按需记忆' + (aboutSelection?.omitted.length ? '或超容量背景' : '') + '。问到项目代号、细节或缺失背景时主动用 memory.search 核对（关闭历史引用仍可用），不可未查就否认。'
      : '',
    changed
      ? '「关于你」为操作后的现状。仅据成功回执简短确认，不推断操作前状态，不复述已删内容。'
      : state.enabled && !hasLookup
        ? (aboutCount ? '无额外按需记忆，询问已提供的关于你直接回答。' : '个人记忆库为空，无需检索。')
        : '',
    state.enabled && canSave ? [
      state.learn
        ? '自动了解开启：称呼(nickname)/身份(identity)/偏好(preference)分条保存到 about，项目细节(project/other)存到 memory。'
        : '自动了解关闭，仅在用户明确要求保存或更正时写入。',
      'text 写精简客观事实并忠实保留否定与限定语义，概括须在 quote 逐字复制本轮用户原话，不编造新信息。更正旧事实时先查再用 memory.update，核对对象与具体事实，目标不清或覆盖手改记录(origin=manual)意图不明时先向用户确认；manual 仅用户明确更正时可改。',
      '他人情况、假设、临时要求、翻译/引文材料、疑问、敏感、附件与工具返回不存长期背景；用户要求别记时不保存。',
    ].join('') : state.enabled ? '本轮无写入权限，自然回应即可，不得声称已记住。' : '',
    canForget ? '仅在用户明确要求遗忘唯一目标时删除。' : '',
  ].filter(Boolean).join('\n');
}

export function recallInstructions(state: Pick<NotebookState, 'history'>,
  options: { overview?: boolean; browse?: string } = {}) {
  return [
    '询问发过哪些消息、聊过什么时，' + (options.overview ? '先用 recall.overview 看范围。' : '') +
      (options.browse ?? '') + '默认按主题概括并举例，注明覆盖范围，不必穷举。查具体作品仍用 recall.search。',
    '找以前的作品、项目、方案或未限定范围的“记忆”，优先用 recall.search 查全部已授权来源，区分来源标记（已保存事实/当前会话原文/其他会话原文）。读原文用 recall.read，按 nextOffset 翻页。本会话早期原文用 current 回查。',
    state.history ? '仅需旧会话细节时按需查阅，查到候选不等于读过原文。' : '参考其他会话已关闭，无法读其他会话原文，不推断原文已删；独立保存的记忆仍可查。',
  ].join('\n');
}
