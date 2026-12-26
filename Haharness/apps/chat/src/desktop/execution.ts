import type { Choice, Intervention, Message, Note, Progress } from './protocol.js';

type SupplementInput = Extract<Intervention, { type: 'supplement' }>;

// 每次运行都有独立标识。同一回答被重试时，旧窗口事件和旧授权不得落到新任务上。
export class Execution {
  readonly progress: Progress;
  private resume?: () => void;
  private waiting?: Promise<void>;
  private decide: ((accepted: boolean, explicit: boolean) => void) | undefined;
  private refused = false;
  refresh() { this.publish(); }

  constructor(private answer: Message, private publish: () => void, private onSupplement: (input: SupplementInput) => void) {
    this.progress = answer.run = { id: crypto.randomUUID(), started: Date.now(), step: 0, phase: 'thinking', applied: 0 };
  }

  private inference = new AbortController();
  revisionSignal = () => this.inference.signal;
  revision = () => this.answer.revisions?.length ?? this.answer.additions?.length ?? 0;
  checkpoint = async (signal: AbortSignal) => {
    while (this.waiting) {
      signal.throwIfAborted();
      await this.waiting;
    }
  };
  state = (phase: Progress['phase']) => {
    this.progress.phase = phase;
  };
  request = (step: number, budget: import('@haharness/loop').RevisionBudget) => {
    const rounds = this.progress.rounds ??= [];
    const current = rounds.at(-1);
    if (current?.revision === budget.revision) Object.assign(current, budget);
    else {
      const started = Date.now();
      if (current) current.ended = started;
      rounds.push({ ...budget, applied: this.revision(), startAction: this.answer.actions?.length ?? 0,
        firstStep: step, started, knownTokens: 0 });
    }
    for (const rev of this.answer.revisions ?? []) rev.submitted = true;
    this.progress.applied = this.revision();
    this.progress.step = step;
    this.publish();
  };

  confirm = async (note: Note, signal: AbortSignal) => {
    if (this.refused || signal.aborted) return false;
    const outcome = await this.ask({ ticket: crypto.randomUUID(), note: note.id, updated: note.updated }, signal);
    return outcome.accepted;
  };

  requestTools(choice: Choice, reason: string, signal: AbortSignal) {
    if (signal.aborted) return Promise.resolve({ accepted: false, explicit: false });
    return this.ask({ ticket: crypto.randomUUID(), choice, reason }, signal);
  }

  private ask(approval: NonNullable<Progress['approval']>, signal: AbortSignal) {
    this.progress.approval = approval;
    return new Promise<{ accepted: boolean; explicit: boolean }>((resolve) => {
      const abort = () => finish(false, false);
      const finish = (accepted: boolean, explicit: boolean) => {
        signal.removeEventListener('abort', abort);
        this.decide = undefined;
        delete this.progress.approval;
        if (!accepted && explicit && 'note' in approval) this.refused = true;
        resolve({ accepted, explicit });
      };
      this.decide = finish;
      signal.addEventListener('abort', abort, { once: true });
      this.publish();
    });
  }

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
        // 先完成全部输入、权限、冲突与容量校验，有效修订才取消过期确认并中断旧推理。
        this.onSupplement(action);
        this.decide?.(false, false);
        const old = this.inference;
        this.inference = new AbortController();
        old.abort();
        break;
      }
      case 'approve':
      case 'reject':
        if (state.approval?.ticket !== action.ticket || !this.decide) throw new Error('确认已过期');
        this.decide(action.type === 'approve', true);
        break;
    }
    (this.progress.trace ??= []).push({ kind: 'control', action: action.type, revision: state.rounds?.at(-1)?.revision ?? 0, step: this.progress.step });
    if (this.progress.trace.length > 64) this.progress.trace.shift();
    this.publish();
  }

  private release() {
    delete this.progress.paused;
    delete this.waiting;
    this.resume?.();
    delete this.resume;
  }
  finish() {
    this.decide?.(false, false);
    this.release();
    const last = this.progress.rounds?.at(-1);
    if (last) last.ended = Date.now();
    this.progress.elapsed = Date.now() - this.progress.started;
  }
}
