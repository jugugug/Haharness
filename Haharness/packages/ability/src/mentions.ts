import type { Ability, Discovery } from './discovery.js';

export interface Mention { id: string; offset: number }
export interface Choice { id: string; title: string; description: string; icon: string; network: boolean }

// IPC 白名单。实现、数据源与授权策略留在宿主。
export function describe({id,title,description,icon='puzzle',network=false}:Ability): Choice {
  return {id,title,description,icon,network};
}

export function mentionChoices(directory:Discovery, query='') {
  return directory.discover({ mentionable:true, available:true, query, limit:20 }).map(describe);
}

export function resolveMentions(directory:Discovery, text:string, input:readonly Mention[] = []) {
  if (!Array.isArray(input) || input.length > 32) throw new Error('无效提及');
  const seen = new Set<string>();
  const choices: Choice[] = [];
  let end = 0;
  const mentions: Mention[] = [];
  for (const m of input) {
    const item = directory.resolve(m?.id);
    if (!item?.mentionable || seen.has(item.id) || !Number.isSafeInteger(m.offset) ||
        m.offset < end || !text.startsWith('@' + item.title, m.offset)) throw new Error('请重新选择提及');
    seen.add(item.id);
    end = m.offset + item.title.length + 1;
    mentions.push({ id:item.id, offset:m.offset });
    choices.push(describe(item));
  }
  return { mentions, choices };
}
