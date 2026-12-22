import type { Handler, Provider } from './capability.js';

/** 缓存属于这一次注册。只共享实现，不缓存调用结果或运行上下文。 */
export function makeLoader<I, O>(provider: Provider<I, O>) {
  if (typeof provider === 'function') return () => provider;
  if (typeof provider?.load !== 'function') {
    throw new TypeError('Expected a handler or an object with a load function');
  }

  let pending: Promise<Handler<I, O>> | undefined;
  const load = provider.load.bind(provider);
  return () => {
    pending ??= Promise.resolve()
      .then(() => load())
      .then((handler) => {
        if (typeof handler !== 'function') throw new TypeError('Expected load() to return a handler');
        return handler;
      })
      .catch((cause: unknown) => {
        pending = undefined;
        throw cause;
      });
    return pending;
  };
}
