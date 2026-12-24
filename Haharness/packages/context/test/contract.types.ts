import type { RunContext } from '@haharness/hacore';
import { buildContext, type ContextReport } from '@haharness/context';

export function checkContext(core: RunContext) {
  const report: Promise<ContextReport> = core.run(buildContext, { capacity: 10, reserve: 1, sections: [] });
  // @ts-expect-error 必须明确可用容量和输出预留
  void core.run(buildContext, { sections: [] });
  return report;
}
