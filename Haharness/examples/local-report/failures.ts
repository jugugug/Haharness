import type { Results } from './contracts.js';

export function describeFailures(results: Results): string {
  const names = results.filter((item) => !item.passed).map((item) => item.name);
  return names.length ? `失败项为${names.join('、')}` : '全部通过';
}
