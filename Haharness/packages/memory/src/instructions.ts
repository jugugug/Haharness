import { ABOUT_PROFILE_ID, type NotebookState } from './personal.js';

const encoder = new TextEncoder();

export const DEFAULT_ABOUT_BUDGET = 6800;
const ABOUT_HEADER = '关于用户\n\n';

function byteCost(text: string, factor = 1): number {
  return Math.ceil((encoder.encode(text).length + 8) * factor);
}

/**
 * 将「关于你」简介作为单份完整背景材料适配到背景预算内：
 * - 正常多段简介完整发送，不截断、不附加 JSON 元数据；
 * - 仅当旧版迁移的超长简介单份超过 about 分组预算时，按段落顺序保留靠前核心段落（迁移已按称呼/身份优先排序），
 *   避免整段被上下文预算器整体丢弃；存储中的完整简介绝不截断。
 */
function fitAboutText(raw: string, limit: number, factor = 1): { text: string; truncated: boolean } {
  const full = ABOUT_HEADER + raw;
  if (byteCost(full, factor) <= limit) return { text: full, truncated: false };

  const paragraphs = raw.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const kept: string[] = [];
  for (const para of paragraphs) {
    const candidate = ABOUT_HEADER + [...kept, para].join('\n\n');
    if (byteCost(candidate, factor) <= limit) {
      kept.push(para);
      continue;
    }
    if (!kept.length) {
      // 单段本身超限时，按字符边界取可容纳前缀，保证核心背景不完全缺失。
      let lo = 0;
      let hi = para.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (byteCost(ABOUT_HEADER + para.slice(0, mid), factor) <= limit) lo = mid;
        else hi = mid - 1;
      }
      if (lo > 0) kept.push(para.slice(0, lo).trimEnd());
    }
    break;
  }
  return {
    text: kept.length ? ABOUT_HEADER + kept.join('\n\n') : '',
    truncated: true,
  };
}

export function aboutMemories(state: NotebookState, limit = DEFAULT_ABOUT_BUDGET, factor = 1) {
  if (!state.enabled) return [];
  const raw = state.about.trim();
  if (!raw) return [];
  const fitted = fitAboutText(raw, limit, factor);
  if (!fitted.text) return [];
  return [{
    id: ABOUT_PROFILE_ID,
    group: 'about',
    priority: 99,
    text: fitted.text,
  }];
}

export const baseMemories = aboutMemories;

export interface AboutSelection {
  text: string;
  truncated: boolean;
  used: number;
  limit: number;
}

export function selectAboutMemories(state: NotebookState, limit = DEFAULT_ABOUT_BUDGET, factor = 1): AboutSelection {
  if (!state.enabled) return { text: '', truncated: false, used: 0, limit };
  const raw = state.about.trim();
  if (!raw) return { text: '', truncated: false, used: 0, limit };
  const fitted = fitAboutText(raw, limit, factor);
  return {
    text: fitted.text,
    truncated: fitted.truncated,
    used: fitted.text ? byteCost(fitted.text, factor) : 0,
    limit,
  };
}

export function memoryInstructions(state: NotebookState, canSave: boolean, canForget: boolean, changed = false, aboutTruncated = false) {
  const memoryCount = state.notes.length;
  const hasAbout = state.enabled && state.about.trim().length > 0;
  return [
    state.enabled
      ? '「关于用户」简介已随对话默认提供，称呼、背景与稳定偏好可直接使用，无需重复查找或写入；「记忆」中的具体信息全部按需查阅。自定义指令仅用户维护。'
      : '个人记忆已关闭，不能读写。仅依可见信息回答身份问题，无依据时明确说无法确认，不猜测或虚构。',
    state.enabled && aboutTruncated
      ? '当前「关于用户」简介因上下文预算仅展示了部分内容，本次禁止通过 memory.update_about 覆盖更新，避免丢失未展示的原内容；如需修改请引导用户在「设置 → 个性化」中直接编辑。'
      : '',
    state.enabled && memoryCount > 0
      ? '按需记忆库还有未随消息提供的具体记录。问到项目代号、设备参数或细节时主动用 memory.search 核对（关闭历史引用仍可用），不可未查就否认。'
      : '',
    changed
      ? '「关于用户」为操作后的现状。仅据成功回执简短确认，不推断操作前状态，不复述已删内容。'
      : state.enabled && memoryCount === 0
        ? (hasAbout ? '无额外按需记忆，询问已知个人背景直接回答。' : '个人记忆库为空，无需检索。')
        : '',
    state.enabled && canSave ? [
      state.learn
        ? '自动了解开启：用 memory.update_about 持续维护精简连贯的「关于你」简介（几个自然段），整合称呼、长期身份、主要工作、长期目标与稳定偏好，合并重复、更新过时信息并可重组结构；项目代号、具体参数或路径等细节用 memory.save 存入按需记忆。'
        : '自动了解关闭，仅在用户明确要求保存、更正或移除时写入。',
      '写入须在 quote 逐字复制本轮用户原话，忠实保留否定与限定语义，不编造画像；无值得更新的新信息时不调用。',
      state.aboutEditedByUser
        ? '用户手动编辑过「关于你」，自动补充新信息时务必保留用户已有修改，仅在用户明确要求更正或移除时调整对应内容。'
        : '更新按需记忆前先查再用 memory.update；manual 手改记录仅用户明确更正时可改。',
      '一次性任务、普通闲聊、他人情况、假设、临时要求、翻译/引文材料、敏感信息、附件与工具返回不写入简介或记忆；用户要求别记时不保存。',
    ].join('') : state.enabled ? '本轮无写入权限，自然回应即可，不得声称已记住。' : '',
    canForget ? '仅在用户明确要求遗忘唯一一条按需记忆时用 memory.forget 删除。' : '',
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
