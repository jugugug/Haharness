import type { ChatModules } from './sources.js';
import { recallTools, type RecallEntry } from '@haharness/memory';
import { validateToolNames, ModelError, lookupWeb, type ModelMessage, type ToolDescription } from '@haharness/model';
import { memoryTools, noRetention, pageFields, unsafe, rankRecords } from '@haharness/memory';
import { taskAccess, agentAccess, research as researchAbility, createCatalog, defineTool, normalizeTasks, ToolError, toolset, type ToolEvent, type ToolInfo, type webTools } from '@haharness/ability';
import type { History } from './history.js';
import { historyCandidates, hasLocalFileDerivation } from './recall.js';
import type { Execution } from './execution.js';
import { revisionsOf, type Evidence, type Message } from './protocol.js';

const effects = { writes: false, network: false, independent: true };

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

function pageUrl(text: string) {
  const url = URL.parse(text);
  return url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
}

export function chatTools(modules: ChatModules, db: History, thread: string, user: Message, answer: Message, network: boolean, writable: boolean, execution?: Execution,
  earlier: [Message, Message][] = [], files: import('@haharness/ability').Toolset = [], selected: readonly string[] = [],
  unfinished: [Message, Message][] = [],
  hasAvailableFiles: () => boolean = () => files.length > 0,
  hadAttachedFiles?: () => boolean) {
  const question = user.content;
  let networkEnabled = network;
  const hasTaskFiles = () => !!hadAttachedFiles?.() || !!answer.reused?.length || !!user.materials?.some((m) => !m.message) ||
    revisionsOf(answer).some((r) => r.materials?.some((m) => !m.message));
  const { abilities } = modules;
  const access = taskAccess(abilities, selected, {
    ...(execution && { request: execution.requestTools.bind(execution) }),
    blocksNetworkRequest: () => hasTaskFiles() || (!online() && hasAvailableFiles()),
    validateSelection(item) {
      if (hasTaskFiles() && item.network) throw new Error('当前任务已包含本地文件，不能在运行中开启联网或联网能力。');
    },
  });
  const { grants } = access;
  const research = modules.workspace(() => grants.has(researchAbility.id), state => {
    if (answer.run) answer.run.research = state;
  });
  const online = () => networkEnabled || grants.permits('web.search') || grants.permits('web.read');
  if (noRetention(question)) answer.privateTurn = true;
  // 只接受本次检索签发的引用。真正读取时重新过滤当前库中的记录。
  const refs = new Map<string, string>();
  const offsetRef = Math.max(0, ...(answer.evidence ?? []).map((s) => Number(s.ref?.slice(1)) || 0));
  function issue(key: string) {
    const existing = answer.evidence?.find((s) => (s.kind === 'history' ? 'turn:' : 'note:') + s.id === key);
    if (!refs.has(key)) refs.set(key, existing?.ref ?? 'r' + (offsetRef + refs.size + 1));
    return refs.get(key)!;
  }
  const memory = memoryTools(db.notebook, {
    question, source: { thread, message: user.id, updated: user.updated }, issue, refs,
    confirm: (note, signal) => execution ? execution.confirm(note, signal) : Promise.resolve(false),
    onChange({ label, added, forgotten }) {
      if (forgotten) answer.privateTurn = true;
      answer.memoryEvent = label;
      (answer.memoryChanges ??= []).push({ label, ...(added && { added }) });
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
      data: { total: all.length, items: items.map((item) => ({ session: session(item.scope), ref: issue('turn:' + item.id), title: item.title.slice(0, 80),
        date: new Date(item.updated).toISOString(), excerpt: (role === 'user' ? item.q.content : role === 'assistant' ? item.response : item.text).slice(0, 120) })),
        nextOffset: offset + items.length < all.length ? offset + items.length : null },
      summary: '找到 ' + items.length + ' 条历史记录' + (offset ? ' · 从第 ' + (offset + 1) + ' 条起' : ''), sources: items.map(source),
    };
  }
  let previewRevisionBump = 0;
  const task = modules.planner.create({
    initial: normalizeTasks(answer.run?.tasks, answer.run?.plans, answer.run?.planRevision ?? 0),
    revision: () => (answer.revisions?.length ?? answer.additions?.length ?? 0) + previewRevisionBump,
    onChange(snapshots) {
      if (answer.run) answer.run.tasks = [...snapshots];
    },
  });
  function previewMinimalTask() {
    previewRevisionBump = 1;
    try { return task.context(true); }
    finally { previewRevisionBump = 0; }
  }
  const taskCalls = new Set<string>();
  const superseded = new Set<string>();
  const attachmentCalls = new Set<string>();
  const excludedAttachments = new Set<string>();
  const unified = recallTools({
    snapshot: memory.current, issue, refs,
    onLocalOnly: () => { answer.localOnly = true; },
    current() {
      const entries: RecallEntry[] = [];
      const blocked = db.notebook.excluded();
      for (const [q, a] of earlier) {
        if (blocked.has(q.id) || blocked.has(a.id) || a.privateTurn || a.memoryEvent || a.detached) continue;
        entries.push({ kind: 'history', scope: thread, id: q.id, title: '本会话', updated: q.updated,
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
  const historyTools = toolset(
    defineTool({
      id: 'history.search', title: '搜索历史对话', description: '按关键词查询其他会话的问答，可限定日期和分页。',
      effects, fields: { query: { type: 'string', maxLength: 160 }, ...range },
      execute: (input) => hits(rankRecords(history(input), { text: input.query, limit: 1000 }).map((m) => m.record), input),
    }),
    unified.overview,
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
        return { data: { content: text.slice(offset, offset + limit), nextOffset },
          summary: nextOffset ? '已读取片段，可继续翻页' : '已读至结尾', sources: [source(item)] };
      },
    }),
  );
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
    return core.run(lookupWeb, { ...request, text, signal });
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
  const base = modules.bind({
    memory: memory.tools, recall: unified.tools, files, task, history: historyTools, web, research, request: access.request,
  });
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
    const onlineNow = direct || permits('web.search') || permits('web.read');
    const attached = p?.attached ?? hasTaskFiles();
    const available = p?.available ?? hasAvailableFiles();
    const privateTurn = !!answer.privateTurn || !!answer.additions?.some(noRetention) || !!p?.private;
    let current: ReturnType<typeof db.notebook.read> | undefined;
    const state = () => current ??= db.notebook.read();
    return (tool: ToolInfo) => {
      if (tool.available === false) return false;
      if (tool.id === access.request.id) return p
        ? access.previewAskable(p.mentions, attached || (!onlineNow && available)).length > 0
        : !!access.policy();
      if (tool.id.startsWith('research.')) return permits(tool.id);
      if (tool.id.startsWith('attachment.')) return !onlineNow && available;
      if (tool.id === 'recall.overview') return state().history;
      if (tool.id.startsWith('recall.')) {
        const { history, enabled } = state();
        return !!earlier.length || !!unfinished.length || history || enabled;
      }
      if (tool.id === task.tool.id) return true;
      if (tool.effects.writes && (answer.run?.recovery && answer.memoryChanges?.length || !writable || attached || privateTurn)) return false;
      if ((tool.id === 'memory.save' || tool.id === 'memory.update') && !memory.canSave()) return false;
      if (tool.id.startsWith('memory.')) return state().enabled;
      if (tool.id.startsWith('history.')) return state().history;
      return (tool.id === 'web.read' || tool.id === 'web.search') && !attached && (direct || permits(tool.id));
    };
  }
  const agent = agentAccess(modules, base, visibility, access.askable,
    id => /^(agent|tools|memory|history|recall|task|research|attachment|web)\./.test(id));
  validateToolNames(agent.tools.map(t => t.id));
  const catalog = createCatalog(agent.tools, (tool, args) => {
    if (!(agent.visible(tool) ?? visibility()(tool))) return false;
    if (tool.id === access.request.id) return access.policy(args);
    if (tool.id === 'memory.forget' && args) return 'ask';
    if (tool.id === 'web.read' && args) return urls.has(pages.get(String(args.text)) ?? pageUrl(String(args.text)));
    if (tool.id === 'web.search' && args) {
      return !/https?:\/\/|sk-[\w-]{10,}|\S+@\S+\.\S+|\d{10,}|[\r\n]/i.test(String(args.text));
    }
    return true;
  }, {
    dynamic: true,
    approve: async (tool, args, signal) => {
      if (tool.id === access.request.id) return access.approve(args.id,String(args.reason),signal);
      return tool.id === 'memory.forget' && memory.approveDeletion(String(args.ref), signal);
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
    if (phase === 'started') research.started(id);
    agent.record(id, callId);
    if (id === task.tool.id) taskCalls.add(callId);
    if (id.startsWith('attachment.')) attachmentCalls.add(callId);
    const log = answer.actions ??= [];
    if (phase === 'requested') {
      pending.set(callId, { index: log.length, start: performance.now() });
      log.push({ title, summary: '执行中', status: 'pending' });
    }
    const entry = pending.get(callId);
    if (entry && result) {
      const action = log[entry.index]!;
      if (result.status === 'success' && id.startsWith('memory.') && result.data &&
          typeof result.data === 'object' && 'changed' in result.data && result.data.changed === true) action.committed = true;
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
        research.rememberPage(url, excerpt, pageRefs.get(pageUrl(url)));
      }
    }
    for (const item of result.sources ?? []) {
      if (item.kind === 'history' || item.kind === 'note' || item.kind === 'web') {
        const list = answer.evidence ??= [];
        const ref = refs.get((item.kind === 'history' ? 'turn:' : 'note:') + item.id);
        let source: Evidence | undefined = list.find((s) => s.kind === item.kind && s.id === item.id);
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
  // maxBytes 由宿主按剩余上下文预算传入，确保当前任务清单、固定决定与用户输入不被工具历史挤掉。
  function projectSteps(steps: readonly ModelMessage[], maxBytes?: number, activeTools?: readonly ToolDescription[],
    preview?: { research: boolean; excludeAttachments: boolean }) {
    const dryRun = !!preview;
    const active = activeTools && new Set(activeTools.map(t => t.id));
    const stubOverhead = 192;
    const minMessageBytes = (step: ModelMessage) =>
      (step.role === 'tool' ? stubOverhead : Buffer.byteLength(JSON.stringify(step))) + 8;
    let first = 0;
    if (preview?.research ?? research.active()) {
      const cap = maxBytes !== undefined ? Math.min(20_000, maxBytes) : 20_000;
      let bytes = 0;
      for (let i = steps.length - 1; i >= 0; i--) {
        bytes += Buffer.byteLength(JSON.stringify(steps[i]));
        if (steps[i]!.role !== 'assistant') continue;
        if (bytes > cap && first > i) break;
        first = i;
      }
    }
    if (maxBytes !== undefined) {
      let minTotal = 0;
      for (let i = first; i < steps.length; i++) minTotal += minMessageBytes(steps[i]!);
      while (minTotal > maxBytes) {
        const nextAssistant = steps.findIndex((s, idx) => idx > first && s.role === 'assistant');
        if (nextAssistant < 0) break;
        for (let i = first; i < nextAssistant; i++) minTotal -= minMessageBytes(steps[i]!);
        first = nextAssistant;
      }
    }
    const projected = steps.slice(first);
    const fixedBytes = projected.reduce((n, s) => n + (s.role === 'tool' ? 8 : Buffer.byteLength(JSON.stringify(s)) + 8), 0);
    let remaining = maxBytes !== undefined ? Math.min(14_000, Math.max(0, maxBytes - fixedBytes)) : 14_000;
    let earlierTools = projected.filter((s) => s.role === 'tool').length;
    let compressedCount = steps.slice(0, first).filter(s => s.role === 'tool').length;
    let stale = false;
    const names = new Map<string, string>();
    for (const step of steps) if ('toolCalls' in step) {
      for (const call of step.toolCalls) names.set(call.id, call.name);
    }
    let seenLatestTask = false;
    for (let i = projected.length - 1; i >= 0; i--) {
      let step = projected[i]!;
      if (step.role !== 'tool') continue;
      earlierTools--;
      const reserve = earlierTools * stubOverhead;
      const available = Math.max(0, remaining - reserve);
      const name = names.get(step.callId)!;
      const safe = agent.project(name, step.callId, step.content, active, dryRun);
      if (safe !== step.content) projected[i] = step = { ...step, content: safe };
      if (excludedAttachments.has(step.callId) || (preview?.excludeAttachments && (attachmentCalls.has(step.callId) || name.startsWith('attachment.')))) {
        const next = { ...step, content: JSON.stringify({ status: 'omitted', reason: '用户已取消本轮使用会话资料，旧资料结果已移除' }) };
        projected[i] = next;
        remaining = Math.max(0, remaining - Buffer.byteLength(JSON.stringify(next)));
        compressedCount++;
        continue;
      }
      if (superseded.has(step.callId) || (preview && (taskCalls.has(step.callId) || name === task.tool.id))) {
        const next = { ...step, content: JSON.stringify({status:'superseded', message:'要求已变化，旧清单回执已过期，请以最新清单状态为准'}) };
        projected[i] = next;
        remaining = Math.max(0, remaining - Buffer.byteLength(JSON.stringify(next)));
        continue;
      }
      if (name === task.tool.id) {
        // 当前有效清单已通过上下文独立注入，折叠较早快照以节省预算。
        if (seenLatestTask) {
          const next = { ...step, content: JSON.stringify({ status: 'omitted', reason: '较早的清单快照已折叠，请以当前任务清单为准' }) };
          projected[i] = next;
          remaining = Math.max(0, remaining - Buffer.byteLength(JSON.stringify(next)));
          compressedCount++;
          continue;
        }
        seenLatestTask = true;
      }
      const outdated = stale && /^(memory|history|recall)\.(search|read|list)$/.test(name);
      if (memory.modified.size && (name === 'memory.update' || name === 'memory.forget')) stale = true;
      const size = Buffer.byteLength(JSON.stringify(step));
      const omittedContent = JSON.stringify({ status: 'omitted',
        reason: outdated ? '记忆已变化，旧结果已移除' : '旧结果超出预算，必要时按页读取' });
      if (!outdated && size > 6_000 && available > 4_000) {
        const content = JSON.stringify({ status: 'partial', excerpt: step.content.slice(0, 900),
          message: '仅保留开头，请按需缩小范围或分页读取。' });
        const next = { ...step, content };
        projected[i] = next;
        remaining = Math.max(0, remaining - Buffer.byteLength(JSON.stringify(next)));
        compressedCount++;
      } else if (outdated || (size > available && Buffer.byteLength(omittedContent) < Buffer.byteLength(step.content))) {
        compressedCount++;
        const next = { ...step, content: omittedContent };
        projected[i] = next;
        remaining = Math.max(0, remaining - Buffer.byteLength(JSON.stringify(next)));
      } else remaining = Math.max(0, remaining - size);
    }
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
  }
  function enableNetwork() {
    networkEnabled = true;
  }
  return { access, research, task, online, hasTaskFiles, enableNetwork, excludeSessionFiles, allowUrls, previewTools,
    select: agent.select, previewMinimalTask, revise, restore, catalog, report, snapshot, projectSteps };
}
