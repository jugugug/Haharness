// 即使底层实现未及时响应取消，也不能让迟到的响应推进已终止的循环。
export async function untilAbort<T>(job: Promise<T>, signal: AbortSignal) {
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try { return await Promise.race([job, cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}

// 一次运行里的推理修订与暂停。宿主先完成输入校验，只有接受新要求才调用 revise。
export class RunControl {
  private inference = new AbortController();
  private pauseGate: PromiseWithResolvers<void> | undefined;
  private pending: ((accepted: boolean, explicit: boolean) => void) | undefined;

  revisionSignal = () => this.inference.signal;
  checkpoint = async (signal: AbortSignal) => {
    signal.throwIfAborted();
    while (this.pauseGate) await untilAbort(this.pauseGate.promise, signal);
  };

  pause() {
    this.pauseGate ??= Promise.withResolvers<void>();
  }
  resume() {
    this.pauseGate?.resolve();
    this.pauseGate = undefined;
  }
  revise() {
    this.pending?.(false, false);
    const old = this.inference;
    this.inference = new AbortController();
    old.abort();
  }
  finish() {
    this.pending?.(false, false);
    this.resume();
  }

  waitForDecision(signal: AbortSignal, settled: (accepted: boolean, explicit: boolean) => void) {
    if (this.pending) throw new Error('已有确认正在等待');
    return new Promise<{ accepted: boolean; explicit: boolean }>(resolve => {
      const abort = () => finish(false, false);
      const finish = (accepted: boolean, explicit: boolean) => {
        signal.removeEventListener('abort', abort);
        this.pending = undefined;
        settled(accepted, explicit);
        resolve({ accepted, explicit });
      };
      this.pending = finish;
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
  }
  decide(accepted: boolean) {
    if (!this.pending) throw new Error('确认已过期');
    this.pending(accepted, true);
  }
}
