declare const signature: unique symbol;

/** 使用方和实现方共享同一个契约对象。输入和输出类型都不能被放宽。 */
export interface Capability<in out Input, in out Output> {
  readonly id: string;
  readonly [signature]: [Input, Output];
}

export function defineCapability<Input, Output>(id: string): Capability<Input, Output> {
  if (!id.trim() || id !== id.trim()) {
    throw new TypeError('A capability id must be nonempty and have no surrounding whitespace');
  }
  // 类型签名只在编译期存在。运行时以冻结的对象标识这份契约。
  return Object.freeze({ id }) as Capability<Input, Output>;
}

type Awaitable<T> = T | Promise<T>;

export type Handler<Input, Output> = (
  input: Input,
  context: RunContext,
) => Awaitable<Output>;

/** 直接提供实现，或在首次使用时加载实现。 */
export type Provider<Input, Output> =
  | Handler<Input, Output>
  | { readonly load: () => Awaitable<Handler<Input, Output>> };

/** 组合能力只能通过当前运行使用依赖，不需要持有整个宿主。 */
export interface RunContext {
  has<I, O>(capability: Capability<I, O>): boolean;
  run<I, O>(capability: Capability<I, O>, input: NoInfer<I>): Promise<Awaited<O>>;
}

export interface Hacore extends RunContext {
  register<I, O>(capability: Capability<I, O>, provider: Provider<NoInfer<I>, NoInfer<O>>): void;
  replace<I, O>(capability: Capability<I, O>, provider: Provider<NoInfer<I>, NoInfer<O>>): void;
}
