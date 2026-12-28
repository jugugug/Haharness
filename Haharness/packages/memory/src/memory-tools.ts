import { rankRecords } from './recall.js';
import { defineTool, ToolError, toolset } from '@haharness/ability';
import type { Notebook } from './notebook.js';
import { categories, type Category, type Note, type Reference, type Section } from './personal.js';

export const unsafe = /密码|口令|验证码|身份证|银行卡|病历|疾病|宗教|政治倾向|住址|电话|手机号|密钥|secret|api[ _-]?key|password|token\s*[:=]|sk-[\w-]{10}|\d{10,}|\S+@\S+\.\S+/i;

// 仅在执行边界检查不可由模型自行授予的权限。普通对话没有意图分类前置请求。
export function noRetention(text: string) {
  return /(?:不要|不用|别|禁止|切勿|不许)(?:再|把这(?:条|段)话)?(?:保存|记住|记录|记下|记入|存储|记到)|do not (?:remember|save)|don't (?:remember|save)/i.test(text);
}

const explicitWrite = /^(?:请|麻烦|帮我|请你|请帮我|请将|请把|请为我|你|现在|please )*(?:记住|记下|保存(?:到|为)?(?:长期)?记忆|存入记忆|更新记忆|修改记忆|更正记忆|remember\b|update my memory\b)/i;
const removal = /^(?:请|帮我|麻烦|请你|你|把|现在|please )*(?:忘记|忘掉|删除|移除|清除|forget\b|delete my memory\b)\s*(.+)$/i;

function canForget(question: string, note: Note, notes: Note[]) {
  // 不能仅凭模型选择的 ref 删除。需要本轮命令中的目标能唯一对应原记录。
  const target = removal.exec(question.trim())?.[1]?.split(/[，,。；;！!\n]/)[0];
  if (!target || /全部|所有|全都|一切|all\b|[?？]/i.test(question)) return false;
  const key = target.replace(/^(?:关于|我的|我那条|有关|那条|这条|the )+/i, '')
    .replace(/(?:的|相关|这条|那条|记忆|记录|这一条|那一条|吧|[。.!！\s])+$/g, '')
    .replace(/[「」“”"']/g, '').trim().toLowerCase();
  if (key.length < 2) return false;
  const matches = notes.filter((n) => n.text.toLowerCase().includes(key));
  return matches.length === 1 && matches[0]?.id === note.id;
}

export const pageFields = {
  offset: { type: 'integer', minimum: 0, maximum: 10_000_000, optional: true, description: '后续页使用上次返回的 nextOffset' },
  limit: { type: 'integer', minimum: 1, maximum: 10, optional: true, description: '每页条数，默认 5' },
} as const;

export const memoryIds = Object.freeze({
  search: 'memory.search', read: 'memory.read', save: 'memory.save', update: 'memory.update', forget: 'memory.forget',
});

export function memoryInvalidates(id: string) {
  return id === memoryIds.update || id === memoryIds.forget;
}

export interface MemoryChange {
  label: string;
  added?: string;
  section?: Section;
  forgotten?: boolean;
}

export interface MemoryTask {
  question: string;
  source: Reference;
  issue: (key: string) => string;
  refs: ReadonlyMap<string, string>;
  onChange?: (change: MemoryChange) => void;
  confirm?: (note: Note, signal: AbortSignal) => Promise<boolean>;
}

export function memoryTools(book: Notebook, task: MemoryTask) {
  const { question, source, issue, refs } = task;
  const privateTurn = noRetention(question);
  let approved: string | undefined;
  const read = { writes: false, network: false, independent: true };
  const write = { writes: true, network: false };
  const ref = { type: 'string', maxLength: 12 } as const;
  const text = { type: 'string', maxLength: 600, description: '只摘录当前用户消息中连续的事实原文，保留否定与纠正语义' } as const;
  const category = { type: 'string', maxLength: 16, description:
    '选择唯一类型：nickname（首选称呼）、identity（个人背景）、preference（长期偏好）、project（项目资料）、other（其他）。前三类默认用作基础背景，后两类按需查阅。' } as const;
  let revision = book.read().revision;
  const touched = new Set<string>();
  const modified = new Set<string>();
  function current() {
    const state = book.read();
    if (state.revision !== revision) throw new ToolError('记忆已在其他地方变更，请重新发送');
    return state;
  }
  function enabled() {
    const state = current();
    if (!state.enabled) throw new ToolError('个人记忆已关闭');
    return state;
  }
  function resolve(key: string) {
    const note = enabled().notes.find((n) => refs.get('note:' + n.id) === key);
    if (!note) throw new ToolError('引用无效，请先检索本轮记忆');
    return note;
  }
  function record(label: string, note: Note, added = false, forgotten = false) {
    revision = book.read().revision;
    touched.add(note.id);
    if (!added) modified.add(note.id);
    task.onChange?.({ label, section: note.section, ...(added && { added: note.id }), ...(forgotten && { forgotten }) });
    return { data: { changed: true, message: label, section: note.section, category: note.category }, summary: label };
  }
  function remember(value: string, type: string | undefined, old?: Note) {
    const state = enabled();
    if (privateTurn) throw new ToolError('本轮用户要求不保存记忆');
    const quote = value.trim();
    const fromUser = question.split(/`{3}/).some((part, i) => i % 2 === 0 && part.includes(quote));
    if (!fromUser) throw new ToolError('未写入，摘录与本轮用户原文不符。请逐字复制一段连续原文，勿改写。');
    if (quote.length < 2 || unsafe.test(question) || unsafe.test(quote) || /[\r\n\0]/.test(quote)) {
      throw new ToolError('未写入，只允许本次用户提供的非敏感事实原文');
    }
    if (old && touched.has(old.id)) throw new ToolError('该条记忆本轮已经处理');
    const explicit = explicitWrite.test(question.trim());
    if (!state.learn && !explicit) throw new ToolError('自动了解已关闭，仅接受用户明确要求的保存或更新');
    if (type !== undefined && !Object.hasOwn(categories, type)) throw new ToolError(category.description);
    if (type === 'nickname' && (!old || old.section === 'about') &&
        state.notes.some((n) => n.section === 'about' && n.category === 'nickname' && n.id !== old?.id))
      throw new ToolError('已有首选称呼。若用户要求更正，先搜索原记录再更新。');
    let note: Note | undefined;
    try {
      note = book.remember(state, {
        text: quote,
        evidence: quote,
        origin: explicit ? 'explicit' : 'learned',
        source,
        old,
        category: type as Category | undefined,
      });
    } catch (err) {
      throw new ToolError(err instanceof Error ? err.message : '未能写入记忆');
    }
    if (!note) return { data: { changed: false, message: '已有相同记忆' }, summary: '已有相同记忆，未重复写入' };
    return record(
      old
        ? (note.section === 'about' ? '已更新关于你' : '已更新记忆')
        : (note.section === 'about' ? '已保存到关于你' : '已保存记忆'),
      note,
      !old,
    );
  }
  const tools = toolset(
    defineTool({
      id: memoryIds.search, title: '搜索记忆', effects: read,
      description: '仅查个人资料，作品或一般回忆请用 recall.search，按内容或类型检索，省略 query 列出可用记忆。更新或遗忘前先取得本轮 ref。',
      fields: { query: { type: 'string', maxLength: 160, optional: true }, ...pageFields },
      execute({ query = '', offset = 0, limit = 5 }) {
        const notes = enabled().notes.map((n) => ({ ...n, scope: 'user', title: categories[n.category] + ' ' + n.category }));
        const hits = rankRecords(notes, { text: query, limit: 1000 }, 'search');
        const items = hits.slice(offset, offset + limit).map((hit) => hit.record);
        return { data: { items: items.map((n) => ({ ref: issue('note:' + n.id), section: n.section, category: n.category, origin: n.origin, excerpt: n.text.slice(0, 140) })),
          nextOffset: offset + items.length < hits.length ? offset + items.length : null },
          summary: '找到 ' + items.length + ' 条记忆', sources: items.map((n) => ({ kind: 'note', id: n.id, updated: n.updated })) };
      },
    }),
    defineTool({
      id: memoryIds.read, title: '阅读记忆', effects: read,
      description: '通过本轮记忆搜索返回的 ref 阅读完整记录。', fields: { ref },
      execute(input) {
        const note = resolve(input.ref);
        return { data: note.text, summary: '已读取 1 条记忆', sources: [{ kind: 'note', id: note.id, updated: note.updated }] };
      },
    }),
    defineTool({
      id: memoryIds.save, title: '保存记忆', effects: write, fields: { text, category },
      description: '保存新的稳定个人信息或用户明确要求保存的事实。已知信息不重复写入。疑问、引用、假设和临时任务不要保存。',
      execute: (input) => remember(input.text, input.category),
    }),
    defineTool({
      id: memoryIds.update, title: '更新记忆', effects: write, fields: { ref, text, category: { ...category, optional: true } },
      description: '仅当用户给出同一事实的新值或纠正旧事实时，用新原文替换一条已检索的记忆，保留原来的用途。目标不唯一先澄清。',
      execute: (input) => remember(input.text, input.category, resolve(input.ref)),
    }),
    defineTool({
      id: memoryIds.forget, title: '遗忘记忆', effects: write, fields: { ref },
      description: '仅在用户明确要求遗忘指定的一条记忆时，用本轮 ref 删除。禁止批量删除，清空请引导用户到设置确认。',
      execute(input) {
        const note = deletion(input.ref);
        if (approved !== note.id) throw new ToolError('未确认删除');
        approved = undefined;
        book.change(revision, { type: 'delete', id: note.id });
        const receipt = record('已删除记忆', note, false, true);
        return { ...receipt, data: { ...receipt.data, existedBefore: true, existsNow: false,
          message: '已核实目标先前存在，经用户确认后删除成功。后续查不到该记录是删除的结果。' } };
      },
    }),
  );
  // 复用执行时的授权边界，避免向模型提供本轮不可能执行的写操作。
  const canSave = () => book.read().learn || explicitWrite.test(question.trim());
  function deletion(key: string) {
    const note = resolve(key);
    if (touched.has(note.id) || !canForget(question, note, enabled().notes))
      throw new ToolError('未删除，请明确指定唯一的一条记忆');
    return note;
  }
  async function approveDeletion(key: string, signal: AbortSignal) {
    approved = undefined;
    const note = deletion(key);
    if (!await task.confirm?.(note, signal) || signal.aborted || deletion(key).id !== note.id) return false;
    approved = note.id;
    return true;
  }
  function available(id: string, writable: boolean) {
    if (!book.read().enabled) return false;
    if (id === memoryIds.search || id === memoryIds.read) return true;
    if (!writable || privateTurn) return false;
    return id === memoryIds.forget || ((id === memoryIds.save || id === memoryIds.update) && canSave());
  }
  return { tools, current, modified, available, approveDeletion };
}
