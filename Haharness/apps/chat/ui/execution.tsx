import { useEffect, useState } from 'react';
import { Check, ChevronRight, Circle, CircleAlert, ListChecks, LoaderCircle, MessageSquarePlus, Minus, Pause, Play, ShieldQuestion } from 'lucide-react';
import { normalizeTasks, summarizeTask, type TaskSnapshot, type TaskStep } from '@haharness/ability';
import type { Intervention, Message, Note, Progress } from '../src/desktop/protocol.js';
import { Source } from './memory.js';
import { Link } from './answers.js';
import './execution.css';

function Duration({ started }: { started: number }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const clock = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(clock);
  }, []);
  return <time>{Math.max(0, Math.floor((now - started) / 1000))} 秒</time>;
}

function Approval({ approval, send }: {
  approval: NonNullable<Progress['approval']>; send: (command: Intervention) => Promise<boolean>;
}) {
  const [note, show] = useState<Note | null>();
  useEffect(() => {
    if ('choice' in approval) return;
    let current = true;
    window.chat.notebook().then((state) => {
      if (current) show(state.notes.find((n) => n.id === approval.note && n.updated === approval.updated) ?? null);
    }).catch(() => show(null));
    return () => { current = false; };
  }, [approval.ticket]);
  if ('choice' in approval) return <section className="approval" role="region" aria-label="工具授权">
    <strong><ShieldQuestion/>允许本次使用{approval.choice.title}吗？</strong>
    <p>助手说明 · {approval.reason}</p>
    <span>{approval.choice.description}</span>
    <div>
      <button onClick={() => void send({type:'reject',ticket:approval.ticket})}>拒绝</button>
      <button className="accept" onClick={() => void send({type:'approve',ticket:approval.ticket})}>允许本次任务</button>
    </div>
  </section>;
  return <section className="approval">
    <strong><ShieldQuestion/>允许删除这条个人记忆吗？</strong>
    <p>{note?.text ?? (note === null ? '原记录已变化，请拒绝并重新核对。' : '正在核对记录…')}</p>
    <span>仅删除这一条，之后的对话将不再使用它。原聊天记录仍保留。</span>
    <div>
      <button onClick={() => void send({ type: 'reject', ticket: approval.ticket })}>拒绝</button>
      <button className="accept" disabled={!note} onClick={() => void send({ type: 'approve', ticket: approval.ticket })}>允许本次删除</button>
    </div>
  </section>;
}

export function RunControls({ thread, reply, extra, edit }: {
  thread: string; reply: Message; extra: string | undefined; edit: (text?: string) => void;
}) {
  const [error, warn] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const run = reply.run;
  if (!run || reply.status !== 'generating') return null;
  const pending = reply.actions?.filter((a) => a.status === 'pending') ?? [];
  const status = run.paused ? '已暂停后续步骤' : (reply.additions?.length ?? 0) > run.applied ? '已接收补充，正在调整任务' : run.approval ? '等待你的选择' : pending.length > 1 ?
    pending.length + ' 项读取中' : pending[0]?.title ?? (reply.content ? '正在回答' : run.step > 1 ? '正在核对结果' : '正在处理');
  async function send(command: Intervention) {
    try {
      await window.chat.control(thread, run!.id, command);
      warn('');
      return true;
    } catch {
      warn('操作未生效，请核对当前任务或补充次数。');
      return false;
    }
  }
  return <div className="column run-controls">
    {run.approval && <Approval key={run.approval.ticket} approval={run.approval} send={send}/>}
    <div className="run-bar">
      <span className="stage">{run.paused ? <Pause/> : <LoaderCircle className="tool-spin"/>}{status}</span>
      <span>{run.rounds && run.rounds.length > 1
        ? '修订 ' + (run.rounds.length - 1) + ' · 第 ' + run.rounds.at(-1)!.step + ' 步'
        : '第 ' + Math.max(1, run.step) + ' 步'}</span><Duration started={run.started}/>
      <div className="run-buttons">
        <button onClick={() => void send({ type: run.paused ? 'resume' : 'pause' })}>
          {run.paused ? <><Play/>继续任务</> : <><Pause/>暂停</>}
        </button>
        <button aria-expanded={extra !== undefined} onClick={() => edit(extra === undefined ? '' : undefined)}>
          <MessageSquarePlus/>补充要求</button>
      </div>
    </div>
    {run.paused && <small>当前请求可能仍会返回。继续前不启动新步骤，运行时限仍生效。</small>}
    {extra !== undefined && <form onSubmit={async (event) => {
      event.preventDefault();
      if (!extra.trim() || submitting) return;
      setSubmitting(true);
      if (await send({ type: 'supplement', text: extra.trim() })) edit(undefined);
      setSubmitting(false);
    }}>
      <textarea autoFocus readOnly={submitting} aria-label="本轮补充要求" rows={2} maxLength={2000} value={extra}
        onChange={(event) => edit(event.target.value)} placeholder="调整本轮任务的范围或回答方式…"/>
      <div><small>补充后更新执行预算，保留已完成的操作和原有权限。</small>
        <button disabled={submitting || !extra.trim()} className="accept">应用到本轮</button></div>
    </form>}
    {error && <small className="error">{error}</small>}
  </div>;
}

function stepVisual(step: TaskStep, running: boolean) {
  switch (step.status) {
    case 'completed':
      return { icon: <Check aria-hidden="true"/>, text: '已完成', cls: 'done' };
    case 'in_progress':
      return { icon: <ChevronRight aria-hidden="true"/>, text: running ? '进行中' : '未完成', cls: running ? 'current' : 'pending' };
    case 'cancelled':
      return { icon: <Minus aria-hidden="true"/>, text: '已取消', cls: 'cancelled' };
    default:
      return { icon: <Circle aria-hidden="true"/>, text: '待处理', cls: 'pending' };
  }
}

function TaskPanel({ reply, tasks }: { reply: Message; tasks: readonly TaskSnapshot[] }) {
  const current = tasks.at(-1)!;
  const previous = tasks.slice(0, -1);
  const summary = summarizeTask(current);
  const active = reply.status === 'generating';
  const running = active && !reply.run?.paused;
  const revised = current.revision < (reply.additions?.length ?? 0);
  const [manual, setManual] = useState<boolean>();
  useEffect(() => { setManual(undefined); }, [reply.id, active]);
  const defaultOpen = active || (reply.status === 'complete' && summary.unresolved);
  const open = manual ?? defaultOpen;

  const briefStatus = active
    ? (reply.run?.paused ? '已暂停' : undefined)
    : reply.status === 'stopped'
      ? '已停止运行'
      : reply.status !== 'complete'
        ? '运行未完成'
        : current.status === 'cancelled'
          ? '清单已取消'
          : summary.unresolved
            ? '步骤未结清'
            : undefined;
  const statusNote = active
    ? (reply.run?.paused ? '已暂停' : undefined)
    : reply.status === 'stopped'
      ? '已停止运行'
      : reply.status !== 'complete'
        ? '运行未完成'
        : current.status === 'cancelled'
          ? (current.reason ? '清单已取消 · ' + current.reason : '清单已取消')
          : summary.unresolved
            ? '回答已结束，步骤未结清' + (current.reason ? ' · ' + current.reason : '')
            : current.reason;

  const warn = !active && (reply.status !== 'complete' || summary.unresolved);
  return <details className={'task-panel' + (warn ? ' unresolved' : '')} open={open}
    onToggle={(event) => {
      const next = event.currentTarget.open;
      if (next !== open) setManual(next);
    }}>
    <summary>
      <span className="task-head">
        <ListChecks aria-hidden="true"/>
        <strong>{current.title}</strong>
        {revised && <span className="task-tag">修订前</span>}
        {reply.run?.research && <span className="task-tag">模型自报</span>}
      </span>
      <span className="task-meta">
        {!open && running && summary.inProgress && <span className="task-active-step">进行中：{summary.inProgress.title}</span>}
        {!open && briefStatus && <span className={'task-tag' + (warn ? ' warn' : '')}>{briefStatus}</span>}
        <span className="task-count">{summary.label}</span>
      </span>
    </summary>
    {statusNote && <div className={'task-status' + (warn ? ' warn' : '')}>{statusNote}</div>}
    <ol className="task-steps">
      {current.steps.map((step) => {
        const view = stepVisual(step, running);
        return <li key={step.id} className={'task-step ' + view.cls}>
          <span className="task-icon">{view.icon}</span>
          <span className="task-step-title">{step.title}</span>
          <span className="task-step-state">{view.text}</span>
        </li>;
      })}
    </ol>
    {previous.length > 0 && <details className="task-history">
      <summary>之前的清单 · {previous.length}</summary>
      {previous.map((item) => {
        const prevSummary = summarizeTask(item);
        return <div key={item.id + '-' + item.version} className="task-history-item">
          <div><strong>{item.title}</strong><span>{prevSummary.label}{item.reason ? ' · ' + item.reason : ''}</span></div>
          <p>{item.steps.map((s) => s.title).join(' → ')}</p>
        </div>;
      })}
    </details>}
  </details>;
}

export function RunLog({ reply }: { reply: Message }) {
  const active = reply.status === 'generating';
  const actions = reply.actions ?? [];
  const tasks = normalizeTasks(reply.run?.tasks, reply.run?.plans, reply.run?.planRevision ?? 0);
  const progress = reply.run;
  const recovered = progress?.recovery;
  const rounds = progress?.rounds ?? [];
  const revisions = rounds.length > 1;
  function divider(index: number) {
    if (!revisions) return null;
    return rounds.filter(r => r.startAction === index).map(round => {
      const old = rounds[rounds.indexOf(round) - 1];
      return <div className="revision-row" key={round.revision}>
        {old?.recovery && <small>{old.recoveryInterrupted ? '恢复已被新要求中断' : '此前已尝试恢复'}</small>}
        <strong>{old ? '修订 ' + round.revision : '原始要求'}</strong>
        <span> · {round.step} 步 · {round.calls} 次工具调用{old && ' · 已更新执行预算'}</span>
        {old && <p>{reply.additions?.slice(old.applied, round.applied).join(' · ')}</p>}
      </div>;
    });
  }
  const failed = reply.status === 'error';
  const count = reply.evidence?.filter(s => s.found).length ?? 0;
  const completed = actions.filter((a) => a.status === 'success').length;
  return <>
    {reply.additions?.map((text, i) => <div className="addition" key={i}>
      <b>补充要求</b>{text}<small>{i < (reply.run?.applied ?? 0) ? '已提交给模型' : active ? '等待下一步' : '未提交'}</small>
    </div>)}
    {progress?.research && <div className="research-progress">
      <strong>深度研究</strong>
      <span>网页来源 {reply.pages?.length ?? 0} · 读取摘要 {reply.evidence?.filter(s => s.kind === 'web' && s.read).length ?? 0}</span>
      <span title="匹配只说明摘录出现在链接摘要中，不代表事实已证实">发现 {progress.research.records} · 摘录匹配 {progress.research.matched} · 涉及 {progress.research.domains} 个域名</span>
    </div>}
    {tasks.length > 0 && <TaskPanel reply={reply} tasks={tasks}/>}
    {(actions.length > 0 || !!progress?.excess?.length || revisions || recovered || failed) && <details className="tool-log run-log" open={active}>
      <summary>{failed || recovered || revisions ? '执行过程 · 工具调用' : '工具调用'} · {actions.length} 次
        {revisions && ' · ' + (rounds.length - 1) + ' 次修订'}
        {progress?.resumed && ' · 继续任务'}
        {recovered && (active ? ' · 正在恢复' : reply.status === 'complete' ? ' · 已恢复' : ' · 恢复未完成')}
        {!!reply.run?.elapsed && reply.run.elapsed >= 100 && <time> · {(reply.run.elapsed / 1000).toFixed(1)} 秒</time>}
        {actions.some((a) => a.status === 'failed') && ' · 有未完成操作'}</summary>
      {actions.map((a, i) => {
        const running = a.status === 'pending' && active;
        const waiting = running && !!reply.run?.approval;
        return <div key={i}>{divider(i)}<div className="tool-step">
          {waiting ? <ShieldQuestion/> : running ? <LoaderCircle className="tool-spin"/> : a.status === 'success'
            ? <Check className="tool-ok"/> : <CircleAlert className="error"/>}
          <strong>{a.title}</strong><span>{a.query && <b>“{a.query}” · </b>}<span>{waiting ? '等待确认' : a.status === 'pending' && !running ? '未完成' : a.summary}</span></span>
          {a.elapsed !== undefined && <time>{a.elapsed < 1000 ? a.elapsed + ' ms' : (a.elapsed / 1000).toFixed(1) + ' 秒'}</time>}
        </div></div>;
      })}
      {divider(actions.length)}
      {progress?.excess?.map((e,i) => <div key={i} className="tool-step recovery-step"><CircleAlert/>
        <strong>工具批次超额</strong><span>申请 {e.requested} 次，剩余 {e.remaining} 次。整批未执行。</span></div>)}
      {recovered && <div className="tool-step recovery-step"><CircleAlert/><strong>模型响应异常</strong>
        <span>{recovered === 'summary' ? '保留结果，重新整理' : '重试模型请求'}</span></div>}
      {failed && <div className="tool-step recovery-step"><CircleAlert className="error"/>
        <strong>{progress?.step ? '第 ' + progress.step + ' 步中断' : '准备任务中断'}</strong><span>{progress?.failure === 'MODEL_PROTOCOL_INVALID'
          ? '调用格式异常，未执行该请求' : '未生成完整回答'}</span></div>}
    </details>}
    {!active && reply.status === 'complete' && recovered === 'summary' && reply.cursor &&
      <small className="run-result">仅整理已取得的结果。上次查询还有后续页面。</small>}
    {!active && reply.status !== 'complete' && completed > 0 && <small className="run-result">
      已完成 {completed} 项操作{count > 0 && '，找到 ' + count + ' 条不同候选，可展开查看来源'}{reply.memoryChanges?.length ? '，已生效的记忆变更保留，重试不会重复写入' : ''}。</small>}
  </>;
}

export function EvidenceList({ reply }: { reply: Message }) {
  const [notes, show] = useState<Note[]>([]);
  const items = reply.evidence ?? [];
  if (!items.length) return null;
  return <details className="tool-log evidence" onToggle={(e) => {
    if (e.currentTarget.open && items.some((s) => s.kind === 'note'))
      void window.chat.notebook().then((state) => show(state.enabled ? state.notes : [])).catch(() => show([]));
    else show([]);
  }}>
    <summary>候选 {items.filter((s) => s.found).length} · 已读 {items.filter((s) => s.read).length} · 明确引用 {items.filter((s) => s.cited).length}</summary>
    <small>按来源去重。已读表示调用了阅读工具，明确引用以回答中的编号或网页链接为准。</small>
    {items.map((s) => {
      const ref = reply.references?.find((r) => r.message === s.id);
      const page = reply.pages?.find((p) => p.url === s.id);
      const note = notes.find((n) => n.id === s.id && n.updated === s.updated);
      return <div key={s.kind + s.id} className="evidence-row">
        <span>{s.ref || '网页'}</span>
        {s.kind === 'history' && ref ? <Source source={ref}/> : s.kind === 'web' && page ?
          <Link url={page.url}>{page.title}</Link> : <span>{note ? note.text.slice(0, 65) : '记录已变化或不可用'}</span>}
        <small>{[s.found && '候选', s.read && '已读', s.cited && '已引用'].filter(Boolean).join(' · ')}</small>
      </div>;
    })}
  </details>;
}
