import assert from 'node:assert/strict';
import { createHacore } from '@haharness/hacore';
import { failures, report, summary, type Results } from './contracts.js';

const core = createHacore();
core.register(summary, (results) => `共 ${results.length} 项检查`);

let loads = 0;
core.register(failures, {
  load: async () => {
    loads++;
    console.log('按需加载失败详情模块');
    return (await import('./failures.js')).describeFailures;
  },
});

// 报告自己决定何时获取详情，Hacore 只负责连接和调用能力。
core.register(report, async ({ results, detailed }, context) => {
  const title = await context.run(summary, results);
  if (!detailed) return title;
  return `${title}，${await context.run(failures, results)}`;
});

const results: Results = [
  { name: '读取配置', passed: true },
  { name: '导入数据', passed: true },
  { name: '导出报告', passed: false },
];

const brief = await core.run(report, { results, detailed: false });
assert.equal(brief, '共 3 项检查');
assert.equal(loads, 0);
console.log('简报', brief);

const full = await core.run(report, { results, detailed: true });
assert.equal(full, '共 3 项检查，失败项为导出报告');
assert.equal(loads, 1);
console.log('详报', full);

core.replace(summary, (items) => `通过 ${items.filter((item) => item.passed).length}/${items.length}`);
const updated = await core.run(report, { results, detailed: true });
assert.equal(updated, '通过 2/3，失败项为导出报告');
assert.equal(loads, 1);
console.log('替换摘要后的详报', updated);
