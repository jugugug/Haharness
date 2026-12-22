import { defineCapability, type Hacore, type RunContext } from '@haharness/hacore';

// 只参与编译。若契约约束意外放宽，未被使用的 @ts-expect-error 会使检查失败。
export function checkSignature(core: Hacore, context: RunContext) {
  const length = defineCapability<string, number>('length');
  core.register(length, (value) => value.length);
  const result: Promise<number> = context.run(length, 'abc');
  // @ts-expect-error 输入类型由契约决定
  void core.run(length, 123);
  // @ts-expect-error 替换必须满足原输出类型
  core.replace(length, () => '3');
  // @ts-expect-error 加载的实现也须满足输入类型
  core.register(length, { load: () => (value: number) => value });
  // @ts-expect-error 组合能力没有宿主的注册接口
  context.register(length, () => 0);
  const asyncLength = defineCapability<string, Promise<number>>('async-length');
  const flattened: Promise<number> = core.run(asyncLength, 'abc');
  return { result, flattened };
}
