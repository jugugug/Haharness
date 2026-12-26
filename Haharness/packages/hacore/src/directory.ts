import type { Hacore, RunContext } from './capability.js';
import { HacoreError } from './error.js';
import { createHacore } from './hacore.js';

declare const valueType: unique symbol;

/** 特性使用方定义一次契约。capture 负责复制容易被外部修改的字段，不加载实现。 */
export interface Point<in out T> {
  readonly id: string;
  readonly [valueType]: T;
  readonly capture: (value: T) => T;
}

function check(id: string) {
  if (typeof id !== 'string' || !id || id.trim() !== id) throw new TypeError('Invalid declaration id');
}

export function definePoint<T>(id: string, capture: (value: T) => T = value => value): Point<T> {
  check(id);
  if (typeof capture !== 'function') throw new TypeError('Expected a capture function');
  return Object.freeze({ id, capture }) as Point<T>;
}

export interface Entry<T> {
  readonly origin: string;
  readonly id: string;
  readonly value: T;
}

export interface Directory {
  all<T>(point: Point<T>): readonly Entry<T>[];
}

export interface Install {
  readonly register: Hacore['register'];
  offer<T>(point: Point<T>, id: string, value: NoInfer<T>): void;
}

export interface Source {
  readonly id: string;
  /** 仅同步安装可信的本地定义。昂贵的初始化通过 register 的加载器延后。 */
  install(api: Install): undefined;
}

export interface Runtime extends Directory {
  readonly core: RunContext;
}

/** 在私有宿主完成整组装配后一次发布。失败不影响已存在的其他实例。 */
export function assemble(sources: readonly Source[]): Runtime {
  const host = createHacore();
  const origins = new Set<string>();
  const points = new Map<string, object>();
  const entries = new Map<object, Map<string, Entry<unknown>>>();
  const snapshots = new Map<object, readonly Entry<unknown>[]>();
  for (const source of sources) {
    const origin = source.id;
    check(origin);
    if (origins.has(origin)) throw new HacoreError('ALREADY_REGISTERED', [origin]);
    origins.add(origin);
    let open = true;
    const guard = () => { if (!open) throw new TypeError('Installation closed'); };
    const api: Install = {
      register(contract, provider) {
        guard();
        host.register(contract, provider);
      },
      offer(point, id, value) {
        guard();
        check(id);
        if (points.has(point.id) && points.get(point.id) !== point)
          throw new HacoreError('CONTRACT_MISMATCH', [origin, point.id]);
        points.set(point.id, point);
        const group = entries.get(point) ?? new Map<string, Entry<unknown>>();
        if (group.has(id)) throw new HacoreError('ALREADY_REGISTERED', [origin, point.id, id]);
        group.set(id, Object.freeze({ origin, id, value: point.capture(value) }));
        entries.set(point, group);
      },
    };
    try {
      const result: unknown = source.install(Object.freeze(api));
      if (result !== undefined) {
        if (result instanceof Promise) void result.catch(() => {});
        throw new TypeError('Expected synchronous installation with no return value');
      }
    } finally {
      open = false;
    }
  }
  for (const [key, group] of entries) snapshots.set(key, Object.freeze([...group.values()]));
  const empty = Object.freeze([]);
  const runtime: Runtime = {
    core: Object.freeze({ has: host.has, run: host.run }),
    all<T>(point: Point<T>) {
      if (points.has(point.id) && points.get(point.id) !== point)
        throw new HacoreError('CONTRACT_MISMATCH', [point.id]);
      // 同一份契约对象写入并读取这个分组，字符串标识不能替代契约身份。
      return (snapshots.get(point) ?? empty) as readonly Entry<T>[];
    },
  };
  return Object.freeze(runtime);
}
