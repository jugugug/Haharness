import { defineTool, toolset, ToolError } from './tools.js';
import type { ToolBundle } from './permissions.js';

export interface ResearchProgress { records: number; matched: number; domains: number }

export const research: ToolBundle = {
  id: 'deep_research', title: '深度研究', icon: 'telescope', network: true,
  mentionable: true, requestable: true,
  description: '适合需要联网查证、交叉核对多方来源的深入调查。可记录发现、匹配摘要摘录。使用时可能增加耗时和 API 费用。',
  tools: ['web.search', 'web.read', 'research.record', 'research.sources', 'research.list', 'research.verify'],
};

export const researchLimits = Object.freeze({
  revision: Object.freeze({ steps: 40, calls: 80, duration: 1_200_000 }),
  task: Object.freeze({ steps: 100, calls: 200, duration: 2_700_000, recoveries: 5 }),
});

export function researchWorkspace(active: () => boolean, report: (state: ResearchProgress) => void) {
  let progress: ResearchProgress | undefined;
  function started(id: string) {
    if (!progress && active() && research.tools.includes(id)) {
      progress = { records: 0, matched: 0, domains: 0 };
      report({ ...progress });
    }
  }
  const aliases = new Map<string,string>();
  const reads = new Map<string, string[]>();
  const notes: { url: string; finding: string; quote?: string }[] = [];
  const effects = { network: false, writes: false };
  const url = { type: 'string', maxLength: 1024, description: '本任务 web.read 成功返回的 ref 或原始网址' } as const;
  const tools = toolset(
    defineTool({
      id: 'research.sources', title: '回看已读摘要', effects,
      description: '从本任务缓存回看已读链接的摘要，不联网。按页取两条，压缩后仍可取回。',
      fields: { from: {type:'integer',minimum:1,maximum:800,optional:true} },
      execute({from=1}) {
        const items = Array.from(aliases).slice(from-1,from+1).map(([ref,url])=>({
          ref, url, excerpt:reads.get(url)?.[0]?.slice(0,700),
        }));
        return {data:{total:aliases.size,items},summary:'回看 ' + items.length + ' 条已读摘要'};
      },
    }),
    defineTool({
      id: 'research.record', title: '记录研究发现', effects,
      description: '阅读链接后，记录该来源支持的发现、冲突或待核问题，仅保留在本任务中。',
      fields: { url, finding: { type:'string', maxLength: 300 } },
      execute({url, finding}) {
        url = aliases.get(url) ?? url;
        if (!reads.has(url)) throw new ToolError('请先用 web.read 读取该链接的摘要');
        if (notes.length >= 40) throw new ToolError('记录已满，请整理现有发现');
        const id = notes.push({url, finding});
        if (progress) { progress.records = id; report({ ...progress }); }
        return { data: { id }, summary: '已记录发现 ' + id };
      },
    }),
    defineTool({
      id: 'research.verify', title: '核对摘要摘录', effects,
      description: '用记录编号和来自对应 web.read 摘要的连续原句核对出处。仅匹配摘要，不能证明事实或全文。',
      fields: { id: {type:'integer',minimum:1,maximum:40}, quote: {type:'string',maxLength:200} },
      execute({id,quote}) {
        const note = notes[id - 1];
        if (!note || quote.trim().length < 8 || !reads.get(note.url)?.some(s => s.includes(quote)))
          throw new ToolError('摘要中未匹配到这段原话，请核对编号及至少八个字符的摘录');
        note.quote = quote;
        const verified = notes.filter(n => n.quote);
        if (progress) {
          progress.matched = verified.length;
          progress.domains = new Set(verified.map(n => new URL(n.url).hostname)).size;
          report({ ...progress });
        }
        return { data: { matched: true, url: note.url }, summary: '摘录与返回摘要一致' };
      },
    }),
    defineTool({
      id: 'research.list', title: '回看研究记录', effects,
      description: '按编号回看临时记录，每页三条，压缩后可取回。',
      fields: { from: {type:'integer',minimum:1,maximum:40,optional:true} },
      execute({from = 1}) {
        return {data: {total: notes.length, items: notes.slice(from-1, from+2).map((n,i)=>({id:from+i,...n}))},
          summary: '共 ' + notes.length + ' 条记录'};
      },
    }),
  );
  return { tools, started, active,
    rememberPage(url: string, excerpt: string, ref?: string) {
      reads.set(url, [...(reads.get(url) ?? []), excerpt]);
      if (ref) aliases.set(ref, url);
    },
    resources: () => active() ? researchLimits : undefined,
    recent: () => ({
      已读摘要数: aliases.size,
      最近摘要: Array.from(aliases).slice(-4).map(([ref,url])=>({ref,url,摘要:reads.get(url)?.[0]?.slice(0,220)})),
      发现: notes.slice(-5).map((n,i) => ({ id: Math.max(0, notes.length - 5) + i + 1, ...n })),
    }),
  };
}
