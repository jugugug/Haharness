import type { Capability, Hacore, Handler, Provider, RunContext } from './capability.js';
import { HacoreError } from './error.js';
import { makeLoader } from './provider.js';

// 不同契约的实现存放在同一张表，读取时先校验契约身份再恢复具体类型。
interface Entry {
  readonly contract: { readonly id: string };
  readonly load: () => Handler<never, unknown> | Promise<Handler<never, unknown>>;
}

type Registry = ReadonlyMap<string, Entry>;

function contextFor(registry: Registry, parents: readonly string[]): RunContext {
  return {
    has: (capability) => registry.get(capability.id)?.contract === capability,

    async run<I, O>(capability: Capability<I, O>, input: I): Promise<Awaited<O>> {
      const { id } = capability;
      const path = [...parents, id];
      const entry = registry.get(id);
      if (!entry) throw new HacoreError('NOT_REGISTERED', path);
      if (entry.contract !== capability) throw new HacoreError('CONTRACT_MISMATCH', path);
      if (parents.includes(id)) throw new HacoreError('CIRCULAR_CALL', path);

      let handler: Handler<I, O>;
      try {
        handler = (await entry.load()) as Handler<I, O>;
      } catch (cause) {
        throw new HacoreError('LOAD_FAILED', path, { cause });
      }
      return await handler(input, contextFor(registry, path));
    },
  };
}

export function createHacore(): Hacore {
  let registry: Registry = new Map();

  function install<I, O>(
    capability: Capability<I, O>,
    provider: Provider<I, O>,
    replace: boolean,
  ): void {
    const { id } = capability;
    const current = registry.get(id);
    if (current && current.contract !== capability) throw new HacoreError('CONTRACT_MISMATCH', [id]);
    if (current && !replace) throw new HacoreError('ALREADY_REGISTERED', [id]);
    if (!current && replace) throw new HacoreError('NOT_REGISTERED', [id]);

    // 仅在写入时复制。正在运行的调用持有原表，嵌套调用不会跨版本。
    registry = new Map(registry).set(id, { contract: capability, load: makeLoader(provider) });
  }

  return {
    register: (capability, provider) => install(capability, provider, false),
    replace: (capability, provider) => install(capability, provider, true),
    has: (capability) => registry.get(capability.id)?.contract === capability,
    run: (capability, input) => contextFor(registry, []).run(capability, input),
  };
}
