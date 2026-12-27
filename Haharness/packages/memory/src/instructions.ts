import { categories, type NotebookState } from './personal.js';

export function baseMemories(state: NotebookState) {
  return state.enabled ? state.notes.filter(note => note.usage === 'base').map(note => ({
    id: 'note:' + note.id, group: 'about', priority: note.category === 'nickname' ? 99 : 92,
    text: JSON.stringify({ 来源: '已保存的基础记忆', 类型: categories[note.category], 内容: note.text }),
  })) : [];
}

export function memoryInstructions(state: NotebookState, canSave: boolean, canForget: boolean, changed = false) {
  const pending = state.enabled && state.notes.some((n) => n.usage === 'lookup');
  return [
    state.enabled
      ? '标注“已保存”的资料来自用户个人记忆库，已核实存在。它们不是本轮新陈述。能回答称呼、偏好等问题就直接使用，无需再次查找或写入。称呼和偏好缺少时优先查个人记忆，可省略关键词。单次查询未命中不能推断从未保存。'
      : '个人记忆已关闭，不能读写。仅依据实际可见信息回答身份问题，若无依据，明确说无法确认，不要猜测姓名、职业、兴趣或声称用户提供过信息。',
    pending ? '个人记忆库还有按需资料，未随消息提供。若用户问自己的身份、称呼或偏好而背景不足，先用 memory.search 不填 query 核对，不能凭当前上下文否认记录。' : '',
    changed ? '基础背景显示操作完成后的现状。请依据成功回执简短确认对应变更，不推断操作前的库状态，不复述已删除的内容。' :
    state.enabled && !pending ? (state.notes.length
      ? '没有额外按需记录。若用户只是询问已提供的个人资料，直接回答，不要重复检索。'
      : '个人记忆库当前为空，无需检索。') : '',
    state.enabled && canSave ? [
      state.learn ? '自动了解已开启。主动判断用户自我介绍中哪些是新出现的稳定事实（如平时的称呼、职业身份与长期偏好），对确定且适合长期使用的新事实主动调用 memory.save，逐项核对，不必等用户说记住。' : '自动了解已关闭，本轮用户明确要求保存或更正。',
      '首选称呼用 nickname，用户身份与职业（包括在项目中的角色）用 identity，长期偏好用 preference，项目本身的细节用 project。',
      '不同事实分条保存。逐字复制本轮用户自己陈述的连续原文，不要概括或转换人称。已知事实不重复保存，更正时检索并更新原记录，冲突不明先询问。',
      '只根据每条工具回执确认对应事实。摘录错误可按用户原文修正重试。假设、问题、举例、引文、敏感或临时信息不自动保存。',
    ].join('') : state.enabled ? '本轮没有新增或更新权限。自然回应即可，称呼仅在当前对话中使用。不得声称已记住或承诺以后会记得。' : '',
    canForget ? '仅在用户明确要求遗忘唯一目标时才可删除。' : '',
  ].filter(Boolean).join('\n');
}

export function recallInstructions(state: Pick<NotebookState, 'history'>,
  options: { overview?: boolean; browse?: string } = {}) {
  return [
    '询问发过哪些消息、聊过什么时，' + (options.overview ? '先用 recall.overview 看范围。' : '') +
      (options.browse ?? '') + '默认按主题概括并举例，注明覆盖范围，不必穷举。查具体作品仍用 recall.search。',
    '要找以前的作品、内容、方案或未限定范围的“记忆”，优先用 recall.search 默认范围查全部已授权来源，别把用户的“记忆”局限于个人资料。只查一处无果时换范围或关键词。要求阅读时用 recall.read，长文按 nextOffset 继续，说明未读完部分。本会话早期原文可用 current 回查。指定只查某一范围时严格遵守。',
    state.history ? '仅在需要旧会话细节时按需查阅，查到候选不等于读过原文。' : '参考其他会话已关闭。此时无法读取原文，不推断原文已丢失或被删除。',
  ].join('\n');
}
