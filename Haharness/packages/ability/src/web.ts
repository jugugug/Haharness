import { defineTool, ToolError, toolset, type ToolContext } from './tools.js';

export interface WebLookupPage {
  readonly title: string;
  readonly url: string;
  readonly snippet?: string;
  readonly siteName?: string;
  readonly publishedAt?: string;
}

export type WebLookup = (request: { kind: 'search' | 'read'; text: string }, context: ToolContext) =>
  Promise<{ text: string; pages: readonly WebLookupPage[]; totalTokens?: number; mode?: 'search' | 'fetch' }>;

// 公共元数据与实际装配使用同一份定义，发现不创建网络客户端。
export const webOperations = (['search','read'] as const).map(kind => ({
  kind, id:'web.' + kind, title:kind === 'search' ? '联网搜索' : '阅读链接',
  network:true, tools:['web.' + kind],
  description: kind === 'search' ? '用简短公开关键词搜索互联网摘要。禁止含私人信息、记忆和原文。'
    : '抓取并阅读单个公开网页，text 填原始网址。',
}));

const utf8 = new TextEncoder();
// 留出余量，确保单次结果低于 boundedLoop 的 8192 字节硬上限，且并行两次调用也不触发 14000 字节投影折叠。
const MAX_WEB_RESULT_BYTES = 6_000;

function clip(text: string, max: number) {
  return text.length > max ? text.slice(0, max) + '…' : text;
}

function payloadBytes(data: unknown) {
  return utf8.encode(JSON.stringify({ status: 'success', data })).byteLength;
}

export function webTools(lookup: WebLookup, reference?: (url: string, kind: 'read' | 'search') => string | undefined) {
  // 仅本轮重复阅读同一成功结果时复用，翻页无需再次调用服务商；失败结果绝不缓存。
  const cache = new Map<string, Awaited<ReturnType<WebLookup>>>();
  return toolset(...webOperations.map(({kind,id,title,description}) => defineTool({
    id, title,
    terms: kind === 'search' ? ['新闻', '最新消息', '网上', '网页搜索', '互联网', 'web']
      : ['阅读网页', '打开链接', '读取网址'],
    description: kind === 'read' && reference
      ? '抓取阅读单个网页，text 填搜索返回的 ref 或用户原始网址，勿改写。'
      : description,
    effects: { network: true, writes: false },
    fields: {
      text: { type: 'string', maxLength: kind === 'search' ? 160 : 2048 },
      offset: { type: 'integer', minimum: 0, maximum: 10_000_000, optional: true, description: '继续阅读下一段时传入 nextOffset' },
    },
    async execute({ text, offset = 0 }, context) {
      const key = kind + ':' + text;
      const cached = offset > 0 ? cache.get(key) : undefined;
      const result = cached ?? await lookup({ kind, text }, context);
      if (!cached && result.pages.length > 0) cache.set(key, result);
      let pages = result.pages.filter((p) => p.url.length <= 1024).slice(0, 6)
        .map(p => ({
          title: clip(p.title, 100),
          url: p.url,
          ...(p.snippet && { snippet: clip(p.snippet, 120) }),
          ...(p.siteName && { siteName: clip(p.siteName, 48) }),
          ...(p.publishedAt && { publishedAt: clip(p.publishedAt, 40) }),
          ...(reference ? { ref: reference(p.url, kind) } : {}),
        }));
      if (!pages.length) {
        if (kind === 'search') {
          return {
            data: { mode: 'search', excerpt: clip(result.text || '未检索到匹配的公开网页结果。', 400), pages: [], nextOffset: null },
            summary: '未找到匹配的网页结果',
            sources: [],
          };
        }
        throw new ToolError('未能从该网页提取到可读内容');
      }
      if (offset > 0 && offset >= result.text.length) {
        throw new ToolError('已超出可阅读范围，没有更多内容');
      }
      const mode = result.mode ?? (kind === 'search' ? 'search' : 'fetch');
      let chunk = Math.min(800, Math.max(0, result.text.length - offset));
      const buildData = () => ({
        mode,
        excerpt: result.text.slice(offset, offset + chunk),
        pages,
        nextOffset: offset + chunk < result.text.length ? offset + chunk : null,
      });
      let data = buildData();
      if (payloadBytes(data) > MAX_WEB_RESULT_BYTES) {
        pages = pages.map((p) => (p.snippet ? { ...p, snippet: clip(p.snippet, 60) } : p));
        data = buildData();
      }
      if (payloadBytes(data) > MAX_WEB_RESULT_BYTES) {
        pages = pages.map(({ snippet: _drop, ...rest }) => rest);
        data = buildData();
      }
      while (payloadBytes(data) > MAX_WEB_RESULT_BYTES && chunk > 1) {
        chunk = Math.max(1, Math.floor(chunk / 2));
        data = buildData();
      }
      while (payloadBytes(data) > MAX_WEB_RESULT_BYTES && pages.length > 1) {
        pages = pages.slice(0, -1);
        data = buildData();
      }
      return {
        data,
        summary: kind === 'search'
          ? '获得 ' + pages.length + ' 个网页来源'
          : offset > 0 ? '已继续读取网页片段' : '已抓取网页内容 · ' + pages[0]!.title.slice(0, 60),
        sources: pages.map(({ url, title }) => ({ kind: 'web', id: url, title })),
        ...(cached || result.totalTokens === undefined ? {} : { totalTokens: result.totalTokens }),
      };
    },
  })));
}
