// 查询现有管理器的本地描述。发现不加载正文、不执行工具、不为提及另建注册表。
export interface Ability {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly icon?: string;
  readonly network?: boolean;
  readonly mentionable?: boolean;
  readonly requestable?: boolean;
  readonly available?: boolean;
  readonly tools?: readonly string[];
  readonly targets?: {
    search(query: string, limit: number): readonly Target[];
    resolve(key: string): Target | undefined;
  };
}

export interface Target {
  /** 由提供方签发的公开引用，不能包含内部主键或凭据。 */
  readonly key: string;
  readonly title: string;
  readonly description: string;
}

export type Source = () => readonly Ability[];
export interface DiscoveryQuery {
  query?: string;
  mentionable?: boolean;
  requestable?: boolean;
  available?: boolean;
  limit?: number;
}

function valid(id: string) {
  return typeof id === 'string' && /^[A-Za-z0-9_.-]{1,120}$/.test(id);
}

function child(parent: Ability, item: Target): Ability {
  if (!valid(item.key) || !item.title.trim()) throw new Error('对象引用无效');
  // 对象权限只限此引用，不能由子项隐式获得整个父级的工具范围。
  return {id: parent.id + '/' + item.key, title: item.title, description: item.description,
    mentionable: true, network: !!parent.network, icon: parent.icon ?? 'puzzle'};
}

export function createDiscovery(...sources: Source[]) {
  function inventory() {
    const items = new Map<string, Ability>();
    for (const source of sources) for (const item of source()) {
      if (!valid(item.id) || !item.title.trim() || !item.description.trim() || items.has(item.id)) throw new Error('无效或重复的能力标识');
      items.set(item.id,item);
    }
    return items;
  }

  function discover(options: DiscoveryQuery = {}) {
    const raw = options.query?.trim() ?? '';
    const query = raw.toLowerCase();
    const limit = options.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || query.length > 128) throw new Error('无效能力查询');
    const result = new Map<string, Ability>();
    for (const item of inventory().values()) {
      if (options.mentionable !== undefined && !!item.mentionable !== options.mentionable ||
          options.requestable !== undefined && !!item.requestable !== options.requestable ||
          options.available !== undefined && (item.available !== false) !== options.available) continue;
      if (!query || [item.id,item.title,item.description].some(s => s.toLowerCase().includes(query)))
        result.set(item.id,item);
      if (result.size >= limit) break;
      if (query && options.mentionable && !options.requestable && item.targets && item.available !== false) {
        for (const target of item.targets.search(raw, limit - result.size)) {
          const entry = child(item,target);
          result.set(entry.id,entry);
          if (result.size >= limit) break;
        }
      }
      if (result.size >= limit) break;
    }
    return [...result.values()];
  }

  function resolve(id: string): Ability | undefined {
    if (typeof id !== 'string') return;
    const [root,key,...extra] = id.split('/');
    const item = inventory().get(root!);
    if (!item || item.available === false || extra.length) return;
    if (key === undefined) return item;
    if (!item.mentionable || !valid(key)) return;
    const target = item.targets?.resolve(key);
    return target?.key === key ? child(item,target) : undefined;
  }

  return { discover, resolve };
}
export type Discovery = ReturnType<typeof createDiscovery>;
