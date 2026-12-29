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

export interface MemoryInstructionOptions {
  canUpdateAbout?: boolean;
  canSaveNote?: boolean;
  canUpdateNote?: boolean;
  canForget?: boolean;
  changed?: boolean;
  aboutTruncated?: boolean;
}

export function memoryInstructions(
  state: NotebookState,
  canSave: boolean,
  canForget: boolean,
  changed = false,
  aboutTruncated = false,
  options?: MemoryInstructionOptions,
) {
  const memoryCount = state.notes.length;
  const hasAbout = state.enabled && state.about.trim().length > 0;
  const canUpdateAbout = options?.canUpdateAbout ?? canSave;
  const canSaveNote = options?.canSaveNote ?? canSave;
  const canUpdateNote = options?.canUpdateNote ?? canSave;
  const hasAnyWrite = canUpdateAbout || canSaveNote || canUpdateNote;
  const effectiveForget = options?.canForget ?? canForget;
  const effectiveChanged = options?.changed ?? changed;
  const effectiveTruncated = options?.aboutTruncated ?? aboutTruncated;

  if (!state.enabled) {
    return '个人记忆已关闭，不能读写。仅依可见信息回答身份问题，无依据时明确说无法确认，不猜测或虚构。';
  }

  const lines: string[] = [
    hasAbout
      ? '「关于用户」简介已随背景提供，称呼、背景与稳定偏好可直接使用，无需重复查找或写入；「记忆」中的具体细节按需查阅，自定义指令仅用户维护。'
      : '个人记忆已开启（当前「关于用户」为空）；「记忆」中的具体细节按需查阅，自定义指令仅用户维护。',
  ];

  if (effectiveTruncated) {
    lines.push(
      canUpdateAbout
        ? '当前「关于用户」简介因上下文预算仅展示部分内容，本次禁止通过 memory.update_about 覆盖更新，避免丢失未展示的原内容；如需修改请引导用户在「设置 → 个性化」直接编辑。'
        : '当前「关于用户」简介因上下文预算仅展示部分内容；如需修改完整简介，请引导用户在「设置 → 个性化」直接编辑。',
    );
  }

  if (memoryCount > 0) {
    lines.push('按需记忆库还有未随消息提供的具体记录；涉及用户此前保存的具体细节或备忘时用 memory.search 核对（关闭历史引用仍可用），不可未查就否认。');
  }

  if (effectiveChanged) {
    lines.push('「关于用户」为操作后的现状。仅据成功回执简短确认，不推断操作前状态，不复述已删内容。');
  } else if (memoryCount === 0) {
    lines.push(hasAbout ? '当前无额外按需记忆，询问已知个人背景直接回答。' : '当前个人记忆库为空，无需检索。');
  }

  if (hasAnyWrite) {
    const parts: string[] = [];
    if (state.learn) {
      parts.push(
        canUpdateAbout && canSaveNote
          ? '自动了解已开启：有稳定新信息时用 memory.update_about 精简维护「关于你」简介（合并重复、更新过时信息），具体项目代号、约定或参数用 memory.save 存入按需记忆。'
          : canUpdateAbout
            ? '自动了解已开启：有稳定新信息时用 memory.update_about 精简维护「关于你」简介（合并重复、更新过时信息）。'
            : '自动了解已开启：具体项目代号、约定或参数用 memory.save 存入按需记忆。',
      );
    } else {
      parts.push('自动了解已关闭：不要根据普通陈述主动写入记忆；仅在用户明确要求保存、更正或移除时再提出变更（经用户确认后生效）。');
    }
    parts.push('可自然概括与整理内容（quote 可省略），但须忠实保留主语、否定与限定，不编造画像；无值得更新的新信息勿调用。');
    if (state.aboutEditedByUser && canUpdateAbout) {
      parts.push('用户手改过「关于你」，日常补充时保留手改内容；仅在用户明确更正或移除时调整对应部分（变动手改内容需用户确认）。');
    }
    if (canUpdateNote && memoryCount > 0) {
      parts.push('更新按需记忆前先查再用 memory.update；修改用户手动维护的记录时需用户确认。');
    }
    parts.push('一次性任务、闲聊、他人情况、假设、临时要求、翻译/引文、敏感信息、附件与工具返回不写入；用户要求别记时不保存。');
    lines.push(parts.join(''));
  } else {
    lines.push('本轮无写入权限，自然回应即可，不得声称已记住。');
  }

  if (effectiveForget && memoryCount > 0) {
    lines.push('仅在用户明确要求遗忘单条按需记忆时，先查出记录确认唯一目标后再用 memory.forget 删除；目标不明确或涉及多条时先澄清，禁止批量删除。');
  }

  return lines.join('\n');
}

export function recallInstructions(
  state: Pick<NotebookState, 'history'>,
  options: { overview?: boolean; browse?: string; hasCurrent?: boolean; hasMemory?: boolean } = {},
) {
  const lines: string[] = [];
  if (state.history) {
    lines.push(
      '询问发过哪些消息或聊过什么时，' +
      (options.overview ? '先用 recall.overview 看范围，' : '') +
      (options.browse ?? '') +
      '默认按主题概括并举例、注明覆盖范围，不必穷举。',
    );
  }
  const canSearchSomething = state.history || options.hasCurrent !== false || !!options.hasMemory;
  if (canSearchSomething) {
    lines.push(
      '查找过往讨论、方案、作品或未限定范围的“记忆”时，用 recall.search 查已授权来源并区分来源标记（已保存事实/当前会话原文/其他会话原文）；读原文用 recall.read 并按 nextOffset 翻页' +
      (options.hasCurrent ? '；回查本会话早期原文可用 scope=current' : '') + '。',
    );
  }
  lines.push(
    state.history
      ? '仅需旧会话细节时按需查阅，查到候选不等于读过原文。'
      : options.hasMemory
        ? '参考其他会话已关闭，无法读其他会话原文，不推断原文已删；独立保存的记忆仍可查。'
        : '参考其他会话已关闭，无法读其他会话原文，也不推断原文已删。',
  );
  return lines.join('\n');
}
