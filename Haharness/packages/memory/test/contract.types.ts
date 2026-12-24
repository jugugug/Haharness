import type { RunContext } from '@haharness/hacore';
import { queryMemory, changeMemory, type Stored } from '@haharness/memory';

export function checkMemory(core: RunContext) {
  const records: Promise<Stored[]> = core.run(queryMemory, { scope: 'project' });
  // @ts-expect-error 删除必须提供范围和记录 ID
  void core.run(changeMemory, [{ remove: { id: 'x' } }]);
  return records;
}
