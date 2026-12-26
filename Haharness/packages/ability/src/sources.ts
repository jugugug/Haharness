import { definePoint, type Directory } from '@haharness/hacore';
import { createDiscovery, type Ability } from './discovery.js';

/** 来源可以提供普通对象或操作组合。动态子项仍由原始来源按引用解析。 */
export const abilityPoint = definePoint<Ability>('ability.description', item => Object.freeze({
  ...item,
  ...(item.tools && { tools: Object.freeze([...item.tools]) }),
  ...(item.targets && { targets: Object.freeze({ ...item.targets }) }),
}));

export function abilityDirectory(directory: Directory, available: (item: Ability) => boolean = () => true) {
  const items = directory.all(abilityPoint).map(({ id, value }) => {
    if (value.id !== id) throw new Error('能力标识与声明不一致');
    return value;
  }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const result = createDiscovery(() => items.filter(available));
  result.discover({ limit: 1 }); // 建立入口时检查标识，不读取动态子项。
  return result;
}
