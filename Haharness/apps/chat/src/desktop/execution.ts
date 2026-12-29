import { RunControl } from '@haharness/loop';
import type { Choice, Intervention, MemoryWriteConfirmation, Message, Note, Progress } from './protocol.js';

type SupplementInput = Extract<Intervention, { type: 'supplement' }>;

// 每次运行都有独立标识。同一回答被重试时，旧窗口事件和旧授权不得落到新任务上。
export class Execution {
  readonly progress: Progress;
  private readonly controlState = new RunControl();
  private refused = false;
  refresh() { this.publish(); }

  constructor(private answer: Message, private publish: () => void, private onSupplement: (input: SupplementInput) => void) {
    this.progress = answer.run = { id: crypto.randomUUID(), started: Date.now(), step: 0, phase: 'thinking', applied: 0 };
  }

  revisionSignal = this.controlState.revisionSignal;
  checkpoint = this.controlState.checkpoint;
  revision = () => this.answer.revisions?.length ?? this.answer.additions?.length ?? 0;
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

  confirmWrite = async (memory: MemoryWriteConfirmation, signal: AbortSignal) => {
    if (this.refused || signal.aborted) return false;
    const outcome = await this.ask({ ticket: crypto.randomUUID(), memory }, signal);
    return outcome.accepted;
  };

  requestTools(choice: Choice, reason: string, signal: AbortSignal) {
    if (signal.aborted) return Promise.resolve({ accepted: false, explicit: false });
    return this.ask({ ticket: crypto.randomUUID(), choice, reason }, signal);
  }

  private ask(approval: NonNullable<Progress['approval']>, signal: AbortSignal) {
    const decision = this.controlState.waitForDecision(signal, (accepted, explicit) => {
      delete this.progress.approval;
      if (!accepted && explicit && ('note' in approval || 'memory' in approval)) this.refused = true;
    });
    if (!signal.aborted) {
      this.progress.approval = approval;
      this.publish();
    }
    return decision;
  }

  control(id: string, action: Intervention) {
    const state = this.progress;
    if (state.id !== id || !['thinking', 'calling_tool', 'waiting_approval'].includes(state.phase))
      throw new Error('任务已变化');
    switch (action.type) {
      case 'pause':
        this.controlState.pause();
        state.paused = true;
        break;
      case 'resume':
        this.controlState.resume();
        delete state.paused;
        break;
      case 'supplement': {
        // 先完成全部输入、权限、冲突与容量校验，有效修订才取消过期确认并中断旧推理。
        this.onSupplement(action);
        this.refused = false;
        this.controlState.revise();
        break;
      }
      case 'approve':
      case 'reject':
        if (!state.approval || state.approval.ticket !== action.ticket) throw new Error('确认已过期');
        this.controlState.decide(action.type === 'approve');
        break;
    }
    (this.progress.trace ??= []).push({ kind: 'control', action: action.type, revision: state.rounds?.at(-1)?.revision ?? 0, step: this.progress.step });
    if (this.progress.trace.length > 64) this.progress.trace.shift();
    this.publish();
  }

  finish() {
    this.controlState.finish();
    delete this.progress.paused;
    const last = this.progress.rounds?.at(-1);
    if (last) last.ended = Date.now();
    this.progress.elapsed = Date.now() - this.progress.started;
  }
}
