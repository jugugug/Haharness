import { projectResults } from '@haharness/context';
import type { ChatModules } from './sources.js';
import { recallTools, type RecallEntry } from '@haharness/memory';
import { inspectImage, searchImages, validateToolNames, ModelError, lookupWeb, type ModelMessage, type ToolDescription } from '@haharness/model';
import { memoryInvalidates, memoryTools, noRetention, pageFields, unsafe, rankRecords, type DeliveredUserInput } from '@haharness/memory';
import { type AccessHost, taskAccess, agentAccess, research as researchAbility, createCatalog, defineTool, normalizeTasks, ToolError, toolset, type Choice, type ToolEvent, type ToolInfo, type webTools } from '@haharness/ability';
import type { VerifiedImageRef } from './attachments.js';
import type { History } from './history.js';
import { historyCandidates, hasLocalFileDerivation } from './recall.js';
import type { Execution } from './execution.js';
import { revisionsOf, type Evidence, type Message } from './protocol.js';

const effects = { writes: false, network: false, independent: true };
const assistVisionChoice: Choice = {
  id: 'vision.inspect',
  title: 'DeepSeek Flash 辅助识图',
  description: '将当前允许的图片及问题发给辅助模型 DeepSeek Flash（不传递历史对话，可能产生额外用量），主模型保持不变。',
  icon: 'eye',
  network: false,
};

export function markCitations(answer: Message) {
  const visible = answer.content.replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60]*\x60/g, '');
  const refs = new Set(Array.from(visible.matchAll(/【(r\d+)】/g), (m) => m[1]));
  const urls = new Set(Array.from(visible.matchAll(/\]\((https?:\/\/[^\s)]+)\)/gi), (m) => pageUrl(m[1]!)));
  const pages = answer.evidence?.filter(s=>s.kind==='web') ?? [];
  const cited = new Set<Evidence>();
  for (const url of urls) {
    if (!url) continue;
    const exact = pages.find(p=>pageUrl(p.id)===url);
    // 供应商返回的段落锚点可能没有出现在回答里。只有同页唯一候选才归并。
    const matches = pages.filter(p=>pageUrl(p.id).split('#')[0]===url.split('#')[0]);
    if (exact) cited.add(exact);
    else if (matches.length===1) cited.add(matches[0]!);
  }
  for (const item of answer.evidence ?? []) {
    item.cited = item.kind === 'web' ? cited.has(item) : !!item.ref && refs.has(item.ref);
  }
}
const range = {
  since: { type: 'string', maxLength: 10, optional: true, description: '起始本地日期 YYYY-MM-DD（含）' },
  until: { type: 'string', maxLength: 10, optional: true, description: '结束本地日期 YYYY-MM-DD（含）' },
  ...pageFields,
} as const;

function day(value: string, end = false) {
  const date = new Date(value + 'T00:00:00');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || date.getDate() !== Number(value.slice(-2))) {
    throw new ToolError('请提供有效日期 YYYY-MM-DD');
  }
  if (end) date.setDate(date.getDate() + 1);
  return date.getTime();
}
const reference = { ref: { type: 'string', maxLength: 12 } } as const;

const utf8 = new TextEncoder();
const MAX_TOOL_DATA_BYTES = 6_000;

function clipToolText(text: string, max: number) {
  return text.length > max ? text.slice(0, max) + '…' : text;
}

function formatWebToolError(label: string, err: ModelError): string {
  switch (err.code) {
    case 'MODEL_AUTH':
      return `${label}失败：DeepSeek 鉴权失败，请检查 API Key 配置。`;
    case 'MODEL_BALANCE':
      return `${label}失败：DeepSeek 账户余额不足，请检查余额后再试。`;
    case 'MODEL_RATE_LIMIT':
      return `${label}失败：DeepSeek 请求频率超过限制，请稍后再试。`;
    case 'MODEL_SERVER':
      return `${label}失败：DeepSeek 联网服务暂时不可用，请稍后重试。`;
    case 'MODEL_NETWORK':
      return `${label}失败：无法连接 DeepSeek 联网服务，请检查网络连接。`;
    case 'MODEL_TIMEOUT':
      return `${label}失败：DeepSeek 联网请求超时，请稍后重试。`;
    case 'MODEL_PROTOCOL_INVALID':
      return `${label}失败：DeepSeek 联网服务响应格式异常。`;
    case 'MODEL_EMPTY':
      return `${label}失败：未能从该网页提取到可读正文。`;
    case 'MODEL_ERROR':
      return `${label}失败：请求参数不被服务接受或目标网页无法抓取。`;
    default:
      return `${label}失败：联网服务暂时不可用。`;
  }
}

function pageUrl(text: string) {
  const url = URL.parse(text);
  return url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
}

export interface VisionToolHost {
  readonly nativeVision: boolean;
  readonly approved: boolean;
  readonly allowedImages: () => readonly VerifiedImageRef[];
}

export function chatTools(modules: ChatModules, db: History, thread: string, user: Message, answer: Message, network: boolean, writable: boolean, execution?: Execution,
  earlier: [Message, Message][] = [], files: import('@haharness/ability').Toolset = [], selected: readonly string[] = [],
  unfinished: [Message, Message][] = [],
  hasAvailableFiles: () => boolean = () => files.length > 0,
  hadAttachedFiles?: () => boolean,
  visionHost: VisionToolHost = { nativeVision: true, approved: false, allowedImages: () => [] }) {
  const question = user.content;
  let networkEnabled = network;
  const hasTaskFiles = () => !!hadAttachedFiles?.() || !!answer.reused?.length || !!user.materials?.some((m) => !m.message) ||
    revisionsOf(answer).some((r) => r.materials?.some((m) => !m.message));
  const { abilities } = modules;
  const host: AccessHost = {
    blocksNetworkRequest: () => hasTaskFiles() || hasAvailableFiles(),
    validateSelection(item) {
      if (hasTaskFiles() && item.network) throw new Error('当前任务已包含本地文件，不能在运行中开启联网能力。');
    },
  };
  const access = taskAccess(abilities, selected, host);
  const { grants } = access;
  const research = modules.workspace?.(() => grants.has(researchAbility.id), state => {
    if (answer.run) answer.run.research = state;
  });
  const hasNetworkAbility = () => grants.permits('web.search') || grants.permits('web.read');
  const online = () => networkEnabled || hasNetworkAbility();
  if (noRetention(question)) answer.privateTurn = true;
  // 只接受本次检索签发的引用。真正读取时重新过滤当前库中的记录。
  const refs = new Map<string, string>();
  const offsetRef = Math.max(0, ...(answer.evidence ?? []).map((s) => Number(s.ref?.slice(1)) || 0));
  function issue(key: string) {
    const existing = answer.evidence?.find((s) => (s.kind === 'history' ? 'turn:' : 'note:') + s.id === key);
    if (!refs.has(key)) refs.set(key, existing?.ref ?? 'r' + (offsetRef + refs.size + 1));
    return refs.get(key)!;
  }
  let aboutComplete = false;
  const deliveredUserInputs = (): DeliveredUserInput[] => {
    const baseSource = { thread, message: user.id, updated: user.updated };
    const list: DeliveredUserInput[] = [{ text: user.content, source: baseSource }];
    for (const rev of revisionsOf(answer)) {
      if (rev.submitted) list.push({ text: rev.text, source: { ...baseSource, revision: rev.id } });
    }
    return list;
  };
  const memory = memoryTools(db.notebook, {
    userInputs: deliveredUserInputs, issue, refs,
    aboutComplete: () => aboutComplete,
    confirm: (note, signal) => execution ? execution.confirm(note, signal) : Promise.resolve(false),
    confirmWrite: (request, signal) => execution ? execution.confirmWrite(request, signal) : Promise.resolve(false),
    onChange({ label, added, section, forgotten }) {
      if (forgotten) answer.privateTurn = true;
      answer.memoryEvent = label;
      (answer.memoryChanges ??= []).push({ label, ...(added && { added }), ...(section && { section }), ...(forgotten && { forgotten }) });
      if (added) answer.addedNote = added;
    },
  });
  function history({ since, until }: { since?: string; until?: string } = {}) {
    const from = since ? day(since) : -Infinity;
    const to = until ? day(until, true) : Infinity;
    if (from >= to) throw new ToolError('起始日期不能晚于结束日期');
    return historyCandidates(db.list().filter((t) => t.id !== thread),
      db.notebook.excluded(), memory.current().enabled).filter((t) => t.updated >= from && t.updated < to);
  }
  type Turn = ReturnType<typeof history>[number];
  const source = (item: Turn) => ({ kind: 'history', id: item.id, scope: item.scope, updated: item.updated });
  const sessions = new Map<string, string>();
  function session(scope: string) {
    if (!sessions.has(scope)) sessions.set(scope, 's' + (sessions.size + 1));
    return sessions.get(scope)!;
  }
  function hits(all: Turn[], { offset = 0, limit = 5 }: { offset?: number; limit?: number }, role = 'turn') {
    const items = all.slice(offset, offset + limit);
    return {
      data: { total: all.length, items: items.map((item) => ({ session: session(item.scope), ref: issue('turn:' + item.id), sourceType: '其他会话原文', title: item.title.slice(0, 80),
        date: new Date(item.updated).toISOString(), excerpt: (role === 'user' ? item.q.content : role === 'assistant' ? item.response : item.text).slice(0, 120) })),
        nextOffset: offset + items.length < all.length ? offset + items.length : null },
      summary: '找到 ' + items.length + ' 条历史记录' + (offset ? ' · 从第 ' + (offset + 1) + ' 条起' : ''), sources: items.map(source),
    };
  }
  let previewRevisionBump = 0;
  const task = modules.planner?.create({
    initial: normalizeTasks(answer.run?.tasks, answer.run?.plans, answer.run?.planRevision ?? 0),
    revision: () => (answer.revisions?.length ?? answer.additions?.length ?? 0) + previewRevisionBump,
    onChange(snapshots) {
      if (answer.run) answer.run.tasks = [...snapshots];
    },
  });
  function previewTask(minimal = false) {
    previewRevisionBump = 1;
    try { return task?.context(minimal); }
    finally { previewRevisionBump = 0; }
  }
  const taskCalls = new Set<string>();
  const superseded = new Set<string>();
  const attachmentCalls = new Set<string>();
  const excludedAttachments = new Set<string>();
  const visionCalls = new Set<string>();
  const sessionVisionCalls = new Set<string>();
  const excludedVision = new Set<string>();
  let assistVisionApproved = visionHost.approved;
  let assistVisionRefused = false;
  const visionCache = new Map<string, { data: Record<string, unknown>; summary: string }>();
  const visionCountByKey = new Map<string, number>();
  const vision = !modules.hasVision ? [] : toolset(defineTool({
    id: 'vision.inspect',
    title: '辅助识图（DeepSeek Flash）',
    description: '当主模型不支持直接看图时，按宿主校验的图片引用（如 img1）和具体问题请 DeepSeek Flash 观察图片。禁止传入本机路径或网址。',
    effects: { network: false, writes: false },
    fields: {
      ref: { type: 'string', maxLength: 12, description: '当前已获准图片的引用编号，例如 img1' },
      question: { type: 'string', maxLength: 500, description: '需要核对的具体视觉问题' },
    },
    async execute({ ref, question }, { core, signal }) {
      const cleanRef = ref.trim();
      const cleanQuestion = question.trim();
      if (!cleanQuestion) throw new ToolError('请提供具体的识图问题');
      const target = visionHost.allowedImages().find((item) => item.ref === cleanRef);
      if (!target) throw new ToolError('该图片引用当前不可用或已撤销授权，无法识图');
      const cacheKey = `${target.key}\0${cleanQuestion.toLowerCase()}`;
      const cached = visionCache.get(cacheKey);
      if (cached) return { data: cached.data, summary: cached.summary + '（复用本轮结果）' };
      const used = visionCountByKey.get(target.key) ?? 0;
      if (used >= 4) {
        throw new ToolError('单张图片的辅助识图次数已达上限，请直接基于已有观察结果回答');
      }
      signal.throwIfAborted();
      visionCountByKey.set(target.key, used + 1);
      let res;
      try {
        res = await core.run(inspectImage, { images: [target.imageUrl], question: cleanQuestion, signal });
      } catch (err) {
        if (signal.aborted) throw err;
        const msg = err instanceof ModelError ? err.message : '辅助识图服务暂时不可用';
        throw new ToolError(`辅助识图（DeepSeek Flash）失败：${msg}`);
      }
      // 停止或撤权后拦截迟到结果，避免绕过权限或污染上下文。
      if (signal.aborted) throw signal.reason;
      const stillAllowed = visionHost.allowedImages().some((item) => item.key === target.key);
      if (!stillAllowed || hasNetworkAbility()) {
        throw new ToolError('图片授权已变化或任务已切换联网能力，已拦截迟到的辅助识图结果');
      }
      answer.localOnly = true;
      const data = {
        ref: target.ref,
        title: target.title,
        ...(target.location && { location: target.location }),
        ...(target.origin && { origin: target.origin }),
        auxiliaryModel: res.model,
        observation: res.text,
        limitation: '此结果来自辅助模型 DeepSeek Flash 的文字转述，并非主模型直接看图；如有模糊或缺失请如实说明。',
      };
      const summary = `已通过 DeepSeek Flash 辅助识图 · ${target.title.slice(0, 60)}`;
      visionCache.set(cacheKey, { data, summary });
      return {
        data,
        summary,
        ...(res.totalTokens !== undefined && { totalTokens: res.totalTokens }),
      };
    },
  }));
  const unified = recallTools({
    snapshot: memory.current, issue, refs,
    onLocalOnly: () => { answer.localOnly = true; },
    current() {
      const entries: RecallEntry[] = [];
      const blocked = db.notebook.excluded();
      for (let i = 0; i < earlier.length; i++) {
        const [q, a] = earlier[i]!;
        if (blocked.has(q.id) || blocked.has(a.id) || a.privateTurn || a.memoryEvent || a.detached) continue;
        entries.push({ kind: 'history', scope: thread, id: q.id, title: '本会话 · 第 ' + (i + 1) + ' 轮', updated: q.updated,
          text: '用户：' + q.content + '\n助手：' + a.content,
          ...(hasLocalFileDerivation(q, a) && { localOnly: true }) });
      }
      for (const [q, a] of unfinished) {
        if (blocked.has(q.id) || blocked.has(a.id) || a.privateTurn || a.memoryEvent || a.detached) continue;
        const revs = revisionsOf(a);
        const promptText = [q.content, ...revs.map((r) => r.text)].join('\n');
        const replyText = a.content.trim() || [...revs].reverse().find((r) => !r.beforeDetached && r.before?.trim())?.before?.trim() || '';
        entries.push({ kind: 'history', scope: thread, id: q.id, title: '本会话（未完成）', updated: a.updated,
          text: '用户：' + promptText + (replyText ? '\n助手（未完成）：' + replyText : ''),
          ...(hasLocalFileDerivation(q, a) && { localOnly: true }) });
      }
      return entries;
    },
    history: () => history().map(r => ({ kind: 'history', scope: r.scope, id: r.id, title: r.title,
      updated: r.updated, text: '用户：' + r.q.content + '\n助手：' + r.response })),
    overview() {
      const rows = history().sort((a,b) => b.updated - a.updated);
      return { conversations: new Set(rows.map(t => t.scope)).size, userMessages: rows.length,
        ...(rows.length && { newest: new Date(rows[0]!.updated).toISOString(), oldest: new Date(rows.at(-1)!.updated).toISOString() }) };
    },
  });
  const searchHistory = defineTool({
    id: 'history.search', title: '搜索历史对话', description: '按关键词查询其他会话的问答，可限定日期和分页。',
    effects, fields: { query: { type: 'string', maxLength: 160 }, ...range },
    execute: (input) => hits(rankRecords(history(input), { text: input.query, limit: 1000 }).map((m) => m.record), input),
  });
  const historyTools = toolset(
    defineTool({
      id: 'history.list', title: '查看近期对话', description: '按时间浏览其他会话。省略 role 时每个会话只列最近一轮。按 ref 用 history.read 读原文。',
      effects, fields: { ...range,
        role: { type: 'string', maxLength: 10, optional: true, description: 'user 用户发言，assistant 助手回复，turn 全部问答' },
        order: { type: 'string', maxLength: 4, optional: true, description: 'desc 新到旧，asc 旧到新' },
        session: { type: 'string', maxLength: 12, optional: true, description: '本次列表返回的 session，指定时浏览该会话' } },
      execute(input) {
        const { session: selected, role, order = 'desc' } = input;
        if (!['asc','desc'].includes(order) || role !== undefined && !['user','assistant','turn'].includes(role))
          throw new ToolError('请检查发言角色和时间顺序');
        if (selected !== undefined && ![...sessions.values()].includes(selected)) throw new ToolError('请先获取会话编号');
        let rows = history(input).filter(t => (!selected || sessions.get(t.scope) === selected) &&
          (role !== 'assistant' || t.response)).sort((a,b) => b.updated - a.updated);
        if (!role && !selected) {
          const seen = new Set<string>();
          rows = rows.filter(t => !seen.has(t.scope) && seen.add(t.scope));
        }
        return hits(order === 'asc' ? rows.reverse() : rows, input, role);
      },
    }),
    defineTool({
      id: 'history.read', title: '阅读历史片段', description: '阅读历史检索返回的 ref，未读完时用 nextOffset 继续读取。',
      effects, fields: { ...reference, offset: pageFields.offset,
        limit: { type: 'integer', minimum: 1, maximum: 1800, optional: true, description: '每页字符数' } },
      execute({ ref, offset = 0, limit = 1600 }) {
        const item = history().find((t) => refs.get('turn:' + t.id) === ref);
        if (!item) throw new ToolError('引用无效，请重新检索');
        const text = '用户：' + item.q.content + '\n助手：' + item.response;
        const nextOffset = offset + limit < text.length ? offset + limit : null;
        return { data: { sourceType: '其他会话原文', content: text.slice(offset, offset + limit), nextOffset },
          summary: nextOffset ? '已读取片段，可继续翻页' : '已读至结尾', sources: [source(item)] };
      },
    }),
  );
  const fileIds = new Set(files.map(tool => tool.id));
  const committedMemory = new Set<string>();
  const personalIds = new Set(memory.tools.map(tool => tool.id));
  const hasMemoryResult = new Set([...memory.tools, ...unified.tools, searchHistory, ...historyTools]
    .filter(t => !t.effects.writes).map(t => t.id));
  const urls = new Set<string>();
  // 提供商常为检索页面追加 #1。只接受原链接和去掉片段的同页 URL，不能更换域名、路径、查询或附加片段。
  function allowPage(url: string) {
    if (!url) return;
    urls.add(url);
    urls.add(url.split('#')[0]!);
  }
  function allowUrls(text: string) {
    for (const [raw] of text.matchAll(/https?:\/\/[^\s<>"'，。！？）】]+/gi)) {
      allowPage(pageUrl(raw.replace(/[),.]+$/, '')));
    }
  }
  allowUrls(question);
  for (const rev of revisionsOf(answer)) allowUrls(rev.text);
  const pages = new Map<string,string>();
  const pageRefs = new Map<string,string>();
  const web: Parameters<typeof webTools> = [async (request, { core, signal }) => {
    if (request.kind === 'search' && !unsafe.test(request.text)) {
      const action = answer.actions?.findLast((a) => a.status === 'pending' && a.title === '联网搜索');
      if (action) {
        action.query = request.text;
        execution?.refresh();
      }
    }
    const text = request.kind === 'read' ? pages.get(request.text) ?? request.text : request.text;
    try {
      return await core.run(lookupWeb, { ...request, text, signal });
    } catch (err) {
      if (signal.aborted) throw err;
      if (err instanceof ModelError) {
        throw new ToolError(formatWebToolError(request.kind === 'search' ? '联网搜索' : '阅读链接', err));
      }
      throw err;
    }
  }, (raw, kind) => {
    const url = pageUrl(raw);
    if (!url) return;
    if (!pageRefs.has(url)) {
      const ref = 'w' + (pages.size+1);
      pageRefs.set(url,ref);
      pages.set(ref,url);
    }
    if (kind === 'search') allowPage(url);
    return pageRefs.get(url);
  }];
  const imageSearch = !modules.hasImageSearch ? [] : toolset(defineTool({
    id: 'web.image_search',
    title: '以文搜图',
    description: '用公开文字关键词搜索互联网图片及其来源网页（仅返回文字元数据和来源链接，不自动加载第三方图片）。禁止包含私人信息，也不接受本机图片。',
    effects: { network: true, writes: false },
    fields: {
      query: { type: 'string', maxLength: 160, description: '公开的图片搜索关键词' },
      count: { type: 'integer', minimum: 1, maximum: 10, optional: true, description: '返回结果数量（默认 6）' },
    },
    async execute({ query, count = 6 }, { core, signal }) {
      const clean = query.trim();
      if (!clean) throw new ToolError('请输入非空的图片搜索关键词');
      if (!unsafe.test(clean)) {
        const action = answer.actions?.findLast((a) => a.status === 'pending' && a.title === '以文搜图');
        if (action) {
          action.query = clean;
          execution?.refresh();
        }
      }
      let res;
      try {
        res = await core.run(searchImages, { kind: 'text_to_image', query: clean, count, signal });
      } catch (err) {
        if (signal.aborted) throw err;
        if (err instanceof ModelError) {
          throw new ToolError(formatWebToolError('以文搜图', err));
        }
        throw err;
      }
      let hits = res.results.filter((hit) => hit.pageUrl.length <= 1024).slice(0, 6).map((hit) => {
        const safeUrl = pageUrl(hit.pageUrl);
        if (safeUrl) allowPage(safeUrl);
        let ref: string | undefined;
        if (safeUrl) {
          if (!pageRefs.has(safeUrl)) {
            const nextRef = 'w' + (pages.size + 1);
            pageRefs.set(safeUrl, nextRef);
            pages.set(nextRef, safeUrl);
          }
          ref = pageRefs.get(safeUrl);
        }
        return {
          title: clipToolText(hit.title, 100),
          url: hit.pageUrl,
          ...(ref && { ref }),
          ...(hit.siteName && { siteName: clipToolText(hit.siteName, 48) }),
          ...(hit.alt && { alt: clipToolText(hit.alt, 120) }),
          ...(hit.width !== undefined && hit.height !== undefined && { size: `${hit.width}x${hit.height}` }),
          ...(hit.snippet && { snippet: clipToolText(hit.snippet, 120) }),
        };
      });
      const makeData = () => ({ mode: 'text_to_image', results: hits, note: '仅提供来源链接与图片描述，未自动加载第三方图片资源。' });
      const dataBytes = (data: unknown) => utf8.encode(JSON.stringify({ status: 'success', data })).byteLength;
      let data = makeData();
      if (dataBytes(data) > MAX_TOOL_DATA_BYTES) {
        hits = hits.map(({ snippet: _drop, ...rest }) => rest);
        data = makeData();
      }
      if (dataBytes(data) > MAX_TOOL_DATA_BYTES) {
        hits = hits.map(({ alt: _drop, ...rest }) => rest);
        data = makeData();
      }
      while (dataBytes(data) > MAX_TOOL_DATA_BYTES && hits.length > 1) {
        hits = hits.slice(0, -1);
        data = makeData();
      }
      return {
        data,
        summary: hits.length ? `找到 ${hits.length} 条图片来源` : '未找到匹配的图片来源',
        sources: hits.map(({ url, title }) => ({ kind: 'web', id: url, title })),
      };
    },
  }));
  const groups = modules.bind({
    memory: memory.tools, recall: unified.tools, files, vision, task, searchHistory, overview: unified.overview, history: historyTools, web, imageSearch, research, request: access.request,
  });
  // 只有绑定了申请工具，授权说明、预检与查找才共享申请通道。用户显式提及仍有效。
  if (execution && groups.tools.includes(access.request)) host.request = execution.requestTools.bind(execution);
  // 预检与实际请求共用可见性规则。参数与副作用在调用前另外复查。
  interface Preview {
    mentions: readonly string[];
    web: boolean;
    available: boolean;
    attached: boolean;
    private: boolean;
  }
  function visibility(p?: Preview) {
    const extra = p?.mentions.map(id => abilities.resolve(id)).filter(a => a?.mentionable) ?? [];
    const permits = (id: string) => grants.permits(id) || extra.some(a => a?.tools?.includes(id));
    const direct = networkEnabled || !!p?.web;
    const abilityNet = permits('web.search') || permits('web.read');
    const attached = p?.attached ?? hasTaskFiles();
    const available = p?.available ?? hasAvailableFiles();
    const privateTurn = !!answer.privateTurn || !!answer.additions?.some(noRetention) || !!p?.private;
    let current: ReturnType<typeof db.notebook.read> | undefined;
    const state = () => current ??= db.notebook.read();
    const scope = {
      canAsk: () => p ? access.previewAskable(p.mentions, attached || available).length > 0 : !!access.policy(),
      permits,
      attachments: !abilityNet && available,
      vision: !visionHost.nativeVision && !abilityNet && modules.hasVision && !assistVisionRefused &&
        (p ? (p.attached || visionHost.allowedImages().some((img) => !img.fromSession || p.available)) : visionHost.allowedImages().length > 0),
      imageSearch: (direct || (!attached && abilityNet)) && modules.hasImageSearch,
      history: () => state().history,
      recall: () => !!earlier.length || !!unfinished.length || state().history || state().enabled,
      personal: (id: string) => state().enabled && memory.available(id, writable && !attached && !answer.localOnly && !privateTurn &&
        (!!p || !answer.run?.recovery || !answer.memoryChanges?.length)),
      web: (id: string) => direct || (!attached && permits(id)),
    };
    return (tool: ToolInfo) => tool.available !== false && groups.visible(scope, tool.id);
  }
  const agent = agentAccess(modules, groups.tools, visibility, access.askable,
    id => /^(agent|tools|memory|history|recall|task|research|attachment|web|vision)\./.test(id));
  validateToolNames(agent.tools.map(t => t.id));
  const catalog = createCatalog(agent.tools, (tool, args) => {
    if (!(agent.visible(tool) ?? visibility()(tool))) return false;
    if (tool.id === access.request.id) return access.policy(args);
    if (personalIds.has(tool.id)) return memory.policy(tool.id, args);
    if (tool.id === 'vision.inspect' && args) {
      const ref = String(args.ref ?? '').trim();
      if (!/^img\d+$/.test(ref)) return false;
      if (!visionHost.allowedImages().some((img) => img.ref === ref)) return false;
      return assistVisionApproved ? true : 'ask';
    }
    if (tool.id === 'web.read' && args) return urls.has(pages.get(String(args.text)) ?? pageUrl(String(args.text)));
    if (tool.id === 'web.search' && args) {
      return !/https?:\/\/|file:\/\/|(?:^|[^a-z0-9])[a-z]:[\\/]|sk-[\w-]{10,}|\S+@\S+\.\S+|\d{10,}|[\r\n]/i.test(String(args.text));
    }
    if (tool.id === 'web.image_search' && args) {
      return !/https?:\/\/|file:\/\/|data:image\/|(?:^|[^a-z0-9])[a-z]:[\\/]|sk-[\w-]{10,}|\S+@\S+\.\S+|\d{10,}|[\r\n]/i.test(String(args.query));
    }
    return true;
  }, {
    dynamic: true,
    approve: async (tool, args, signal) => {
      if (tool.id === access.request.id) return access.approve(args.id,String(args.reason),signal);
      if (tool.id === 'vision.inspect') {
        if (!execution) return false;
        const ref = String(args.ref ?? '').trim();
        const q = String(args.question ?? '').trim().slice(0, 120);
        const outcome = await execution.requestTools(assistVisionChoice, `查看图片 ${ref}：${q}`, signal);
        if (outcome.accepted) {
          assistVisionApproved = true;
          return true;
        }
        if (outcome.explicit) assistVisionRefused = true;
        return false;
      }
      return personalIds.has(tool.id) && memory.approve(tool.id, args, signal);
    },
  });

  // 严格按候选修订生效后的状态预览下次请求的真实工具目录，供容量预检使用，不修改实际授权状态。
  function previewTools(extraIds: readonly string[], extraWeb: boolean, skipFiles?: boolean, newLocalFiles = false, extraPrivate = false): ToolDescription[] {
    const visible = visibility({
      mentions: extraIds, web: extraWeb, attached: hasTaskFiles() || newLocalFiles, private: extraPrivate,
      available: skipFiles === true ? false : skipFiles === false ? files.length > 0 : hasAvailableFiles(),
    });
    return agent.tools.filter(t => agent.visible(t, true) ?? visible(t))
      .map(({ id, description, parameters }) => ({ id, description, parameters }));
  }

  function snapshot() {
    try { return memory.current(); }
    catch { throw new ModelError('记忆设置或内容已变化，请重新发送。'); }
  }
  const pending = new Map<string, { index: number; start: number }>();
  function report({ title, phase, result, id, callId = id }: ToolEvent) {
    snapshot();
    if (phase === 'started') research?.started(id);
    agent.record(id, callId);
    if (id === task?.tool.id) taskCalls.add(callId);
    if (fileIds.has(id)) attachmentCalls.add(callId);
    if (id === 'vision.inspect') {
      visionCalls.add(callId);
      if (visionHost.allowedImages().some((img) => img.fromSession)) sessionVisionCalls.add(callId);
    }
    const log = answer.actions ??= [];
    if (phase === 'requested') {
      const auxiliary = id === 'vision.inspect'
        ? 'DeepSeek Flash'
        : id === 'web.search' || id === 'web.image_search'
          ? 'DeepSeek Search'
          : id === 'web.read'
            ? 'DeepSeek Fetch'
            : undefined;
      pending.set(callId, { index: log.length, start: performance.now() });
      log.push({ title, summary: '执行中', status: 'pending', ...(auxiliary && { auxiliary }) });
    }
    const entry = pending.get(callId);
    if (entry && result) {
      const action = log[entry.index]!;
      if (result.status === 'success' && personalIds.has(id) && result.data &&
          typeof result.data === 'object' && 'changed' in result.data && result.data.changed === true) {
        action.committed = true;
        committedMemory.add(callId);
      }
      if (result.status === 'success' && result.totalTokens !== undefined) {
        action.tokens = result.totalTokens;
      }
      action.summary = result.summary;
      action.elapsed = Math.round(performance.now() - entry.start);
      action.status = result.status === 'success' ? 'success' : 'failed';
      pending.delete(callId);
    }
    if (result?.status !== 'success') return;
    if (id.endsWith('.search') || id.endsWith('.list')) {
      const next = (result.data as { nextOffset?: number } | null)?.nextOffset;
      if (typeof next === 'number' && Number.isSafeInteger(next) && next > 0)
        answer.cursor = { tool: id, nextOffset: next };
      else delete answer.cursor;
    }
    if (id === 'web.read' && result.sources?.length === 1) {
      const url = result.sources[0]!.id;
      const excerpt = (result.data as {excerpt:string}).excerpt;
      if (pageUrl(url) && excerpt) {
        research?.rememberPage(url, excerpt, pageRefs.get(pageUrl(url)));
      }
    }
    for (const item of result.sources ?? []) {
      if (item.kind === 'history' || item.kind === 'note' || item.kind === 'web') {
        const list = answer.evidence ??= [];
        const ref = refs.get((item.kind === 'history' ? 'turn:' : 'note:') + item.id);
        let source: Evidence | undefined = list.find((s) => s.kind === item.kind && s.id === item.id);
        if (!source && item.kind === 'web' && id.endsWith('.read')) {
          const base = pageUrl(item.id).split('#')[0];
          if (base) {
            const sameBase = list.filter((s) => s.kind === 'web' && pageUrl(s.id).split('#')[0] === base);
            if (sameBase.length === 1) source = sameBase[0];
          }
        }
        if (!source) {
          source = { kind: item.kind, id: item.id, ...(ref && { ref }),
            ...(item.updated !== undefined && { updated: item.updated }) };
          list.push(source);
        }
        if (item.updated !== undefined) source.updated = item.updated;
        if (id.endsWith('.read')) source.read = true;
        else source.found = true;
      }
      if (item.kind === 'note' && !answer.usedNotes?.includes(item.id)) (answer.usedNotes ??= []).push(item.id);
      if (item.kind === 'history' && item.scope && !answer.references?.some((r) => r.message === item.id)) {
        (answer.references ??= []).push({ thread: item.scope, message: item.id, updated: item.updated! });
      }
      if (item.kind === 'web' && !answer.pages?.some((p) => p.url === item.id)) {
        (answer.pages ??= []).push({ url: item.id, title: item.title ?? item.id });
      }
    }
  }
  // 只替换过期或过长的返回内容，保留每个调用 ID 和工具结果的对应关系。
  function projectSteps(steps: readonly ModelMessage[], fits?: (candidate: readonly ModelMessage[]) => boolean, activeTools?: readonly ToolDescription[],
    preview?: { research: boolean; excludeAttachments: boolean }) {
    const dryRun = !!preview;
    const active = activeTools && new Set(activeTools.map(t => t.id));
    let stale = false;
    let outdatedOverview = false;
    let seenLatestTask = false;
    const omitted = (reason: string) => ({
      content: JSON.stringify({ status: 'omitted', reason }), fixed: true, compressed: true,
    });
    const { projected, compressedCount } = projectResults(steps, {
      fits,
      ...((preview?.research ?? research?.active()) && { windowBytes: 20_000 }),
      project(name, callId, content) {
        if (excludedAttachments.has(callId) || excludedVision.has(callId) ||
          (preview?.excludeAttachments && (attachmentCalls.has(callId) || fileIds.has(name) || sessionVisionCalls.has(callId) || (name === 'vision.inspect' && !visionHost.allowedImages().some((img) => !img.fromSession))))) {
          return omitted('用户已取消本轮使用会话资料，旧资料结果已移除');
        }
        if (superseded.has(callId) || (preview && (taskCalls.has(callId) || name === task?.tool.id))) {
          return { content: JSON.stringify({ status: 'superseded', message: '要求已变化，旧清单回执已过期，请以最新清单状态为准' }), fixed: true };
        }
        if (name === task?.tool.id) {
          if (seenLatestTask) return omitted('较早的清单快照已折叠，请以当前任务清单为准');
          seenLatestTask = true;
        }
        if ((stale && hasMemoryResult.has(name)) || (outdatedOverview && name === unified.overview.id))
          return omitted('记忆已变化，旧结果已移除');
        if (committedMemory.has(callId)) {
          outdatedOverview = true;
          if (memoryInvalidates(name)) stale = true;
        }
        return { content: agent.project(name, callId, content, active, dryRun) };
      },
    });
    if (!dryRun) answer.compressed = compressedCount;
    return projected;
  }
  function restore(evidence: Evidence[]) {
    try {
      const local = evidence.filter(item => item.kind !== 'web');
      const excerpts = unified.restore(local);
      for (const item of local) delete item.cited;
      return excerpts;
    }
    catch { throw new ModelError('来源已变化，无法沿用旧结果。请重新执行。'); }
  }
  function revise() {
    agent.revise();
    for (const id of taskCalls) superseded.add(id);
    taskCalls.clear();
    delete answer.cursor;
  }
  function excludeSessionFiles() {
    for (const id of attachmentCalls) excludedAttachments.add(id);
    for (const id of sessionVisionCalls) excludedVision.add(id);
    if (!visionHost.allowedImages().some((img) => !img.fromSession)) {
      for (const id of visionCalls) excludedVision.add(id);
    }
  }
  function approveAssistVision() {
    assistVisionApproved = true;
    assistVisionRefused = false;
  }
  function enableNetwork() {
    networkEnabled = true;
  }
  function setAboutComplete(complete: boolean) {
    aboutComplete = complete;
  }
  return { access, research, task, online, hasNetworkAbility, hasTaskFiles, enableNetwork, excludeSessionFiles, approveAssistVision, allowUrls, previewTools,
    setAboutComplete, select: agent.select, previewTask, revise, restore, catalog, report, snapshot, projectSteps };
}
