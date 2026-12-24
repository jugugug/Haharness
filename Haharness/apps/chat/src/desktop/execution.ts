import type { Intervention, Message, Note, Progress } from './protocol.js';

// 每次运行都有独立标识。同一回答被重试时，旧窗口事件和旧授权不得落到新任务上。
export class Execution {
  readonly progress: Progress;
  private resume?: () => void;
  private waiting?: Promise<void>;
  private decide: ((value: boolean) => void) | undefined;
  private refused = false;
  refresh() { this.publish(); }

  constructor(private answer: Message, private publish: () => void, private supplement: () => void) {
    this.progress = answer.run = { id: crypto.randomUUID(), started: Date.now(), step: 0, phase: 'thinking', applied: 0 };
  }

  private inference = new AbortController();
  revisionSignal = () => this.inference.signal;
  revision = () => this.answer.additions?.length ?? 0;
  checkpoint = async (signal: AbortSignal) => {
    while (this.waiting) {
      signal.throwIfAborted();
      await this.waiting;
    }
  };
  state = (phase: Progress['phase']) => {
    this.progress.phase = phase;
  };
  request = (step: number) => {
    this.progress.applied = this.revision();
    this.progress.step = step;
    this.publish();
  };

  confirm = (note: Note, signal: AbortSignal) => {
    if (this.refused || signal.aborted) return Promise.resolve(false);
    const ticket = crypto.randomUUID();
    this.progress.approval = { ticket, note: note.id, updated: note.updated };
    return new Promise<boolean>((resolve) => {
      const abort = () => finish(false);
      const finish = (yes: boolean) => {
        signal.removeEventListener('abort', abort);
        this.decide = undefined;
        delete this.progress.approval;
        if (!yes) this.refused = true;
        resolve(yes);
      };
      this.decide = finish;
      signal.addEventListener('abort', abort, { once: true });
      this.publish();
    });
  };

  control(id: string, action: Intervention) {
    const state = this.progress;
    if (state.id !== id || !['thinking', 'calling_tool', 'waiting_approval'].includes(state.phase))
      throw new Error('任务已变化');
    switch (action.type) {
      case 'pause':
        if (!this.waiting) {
          state.paused = true;
          this.waiting = new Promise((resolve) => { this.resume = resolve; });
        }
        break;
      case 'resume':
        this.release();
        break;
      case 'supplement': {
        const text = action.text.trim();
        if (!text || text.length > 2000 || this.revision() >= 8) throw new Error('补充内容超限');
        (this.answer.additions ??= []).push(text);
        this.supplement();
        this.inference.abort();
        this.inference = new AbortController();
        this.decide?.(false);
        break;
      }
      case 'approve':
      case 'reject':
        if (state.approval?.ticket !== action.ticket || !this.decide) throw new Error('确认已过期');
        this.decide(action.type === 'approve');
        break;
    }
    this.publish();
  }

  private release() {
    delete this.progress.paused;
    delete this.waiting;
    this.resume?.();
    delete this.resume;
  }
  finish() {
    this.decide?.(false);
    this.release();
    this.progress.elapsed = Date.now() - this.progress.started;
  }
}
