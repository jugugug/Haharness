import { definePoint, type Install, type Point, type Runtime, type Source } from '@haharness/hacore';

export function checkDeclarations(api: Install, runtime: Runtime) {
  const point = definePoint<number>('value');
  api.offer(point, 'one', 1);
  const values: readonly number[] = runtime.all(point).map(row => row.value);
  // @ts-expect-error 类型由契约确定，不能从第三个参数推导联合类型
  api.offer(point, 'bad', 'one');
  // @ts-expect-error 不允许放宽类型
  const wider: Point<number | string> = point;
  // @ts-expect-error 只读
  runtime.all(point).pop();
  // @ts-expect-error 已装配的宿主不能独立替换实现
  runtime.core.replace;
  // @ts-expect-error 来源声明必须在同步装配期间完成
  const asyncSource: Source = { id: 'bad', async install() {} };
  return { values, wider, asyncSource };
}
