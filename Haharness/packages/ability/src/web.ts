import { defineTool, toolset, type ToolContext } from './tools.js';

export type WebLookup = (request: { kind: 'search' | 'read'; text: string }, context: ToolContext) =>
  Promise<{ text: string; pages: readonly { title: string; url: string }[]; totalTokens?: number }>;

// 公共元数据与实际装配使用同一份定义，发现不创建网络客户端。
export const webOperations = (['search','read'] as const).map(kind => ({
  kind, id:'web.' + kind, title:kind === 'search' ? '联网搜索' : '阅读链接',
  network:true, tools:['web.' + kind],
  description: kind === 'search' ? '用简短公开关键词搜索互联网。禁止包含私人信息、记忆和对话原文。'
    : '阅读用户本轮提供或本轮搜索返回的单个网页链接。text 填完整原始网址。',
}));

export function webTools(lookup: WebLookup, reference?: (url: string, kind: 'read' | 'search') => string | undefined) {
  // 仅本轮重复阅读同一结果时复用，翻页无需再次调用服务商。
  const cache = new Map<string, Awaited<ReturnType<WebLookup>>>();
  return toolset(...webOperations.map(({kind,id,title,description}) => defineTool({
    id, title,
    terms: kind === 'search' ? ['新闻', '最新消息', '网上', '网页搜索', '互联网', 'web']
      : ['阅读网页', '打开链接', '读取网址'],
    description: kind === 'read' && reference
      ? '阅读网页摘要，text 优先填写本次搜索返回的 ref（例如 w1）。也可填写本轮用户给出的完整网址，禁止改写。'
      : description,
    effects: { network: true, writes: false },
    fields: {
      text: { type: 'string', maxLength: kind === 'search' ? 160 : 2048 },
      offset: { type: 'integer', minimum: 0, maximum: 10_000_000, optional: true, description: '继续阅读摘要时传入 nextOffset' },
    },
    async execute({ text, offset = 0 }, context) {
      const key = kind + ':' + text;
      const cached = offset > 0 ? cache.get(key) : undefined;
      const result = cached ?? await lookup({ kind, text }, context);
      if (!cached) cache.set(key, result);
      const pages = result.pages.filter((p) => p.url.length <= 1024).slice(0, 4)
        .map(p => reference ? { ...p, ref: reference(p.url, kind) } : p);
      if (!pages.length) throw new Error('没有可用来源');
      return {
        data: { excerpt: result.text.slice(offset, offset + 800), pages,
          nextOffset: offset + 800 < result.text.length ? offset + 800 : null },
        summary: '获得 ' + pages.length + ' 个网页来源',
        sources: pages.map(({ url, title }) => ({ kind: 'web', id: url, title })),
        ...(cached || result.totalTokens === undefined ? {} : { totalTokens: result.totalTokens }),
      };
    },
  })));
}
