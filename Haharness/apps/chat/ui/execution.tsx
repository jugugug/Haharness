import { useEffect, useState } from 'react';
import { Check, CircleAlert, ListChecks, LoaderCircle, MessageSquarePlus, Pause, Play, ShieldQuestion } from 'lucide-react';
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
    let current = true;
    window.chat.notebook().then((state) => {
      if (current) show(state.notes.find((n) => n.id === approval.note && n.updated === approval.updated) ?? null);
    }).catch(() => show(null));
    return () => { current = false; };
  }, [approval.ticket]);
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
      <span>第 {Math.max(1, run.step)} 步</span><Duration started={run.started}/>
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
      <div><small>提交后中断旧推理，保留已完成的操作。补充不会扩大权限。</small>
        <button disabled={submitting || !extra.trim()} className="accept">应用到本轮</button></div>
    </form>}
    {error && <small className="error">{error}</small>}
  </div>;
}

export function RunLog({ reply }: { reply: Message }) {
  const active = reply.status === 'generating';
  const actions = reply.actions ?? [];
  const plans = reply.run?.plans ?? [];
  const plan = plans.at(-1);
  const revised = !!plan && (reply.run?.planRevision ?? 0) < (reply.additions?.length ?? 0);
  const completed = actions.filter((a) => a.status === 'success').length;
  return <>
    {reply.additions?.map((text, i) => <div className="addition" key={i}>
      <b>补充要求</b>{text}<small>{i < (reply.run?.applied ?? 0) ? '已提交给模型' : active ? '等待下一步' : '未提交'}</small>
    </div>)}
    {actions.length > 0 && <details className="tool-log run-log" open={active}>
      <summary>工具调用 · {actions.length} 次
        {!!reply.run?.elapsed && <time> · {(reply.run.elapsed / 1000).toFixed(1)} 秒</time>}
        {actions.some((a) => a.status === 'failed') && ' · 有未完成操作'}</summary>
      {plan && <div className="plan">
        <strong><ListChecks/>{revised ? '修订前计划' : '任务计划'} · {plan.completed}/{plan.steps.length}</strong>
        {plan.steps.map((step, i) => <div key={i} className={i < plan.completed ? 'done' : ''}>
          <span>{i < plan.completed ? <Check/> : i + 1}</span>{step}</div>)}
        {plans.length > 1 && <details><summary>之前的计划 · {plans.length - 1}</summary>
          {plans.slice(0, -1).map((p, i) => <p key={i}>{p.steps.join(' → ')}</p>)}
        </details>}
      </div>}
      {actions.map((a, i) => {
        const running = a.status === 'pending' && active;
        const waiting = running && !!reply.run?.approval;
        return <div className="tool-step" key={i}>
          {waiting ? <ShieldQuestion/> : running ? <LoaderCircle className="tool-spin"/> : a.status === 'success'
            ? <Check className="tool-ok"/> : <CircleAlert className="error"/>}
          <strong>{a.title}</strong><span>{a.query && <b>“{a.query}” · </b>}<span>{waiting ? '等待确认' : a.status === 'pending' && !running ? '未完成' : a.summary}</span></span>
          {a.elapsed !== undefined && <time>{a.elapsed < 1000 ? a.elapsed + ' ms' : (a.elapsed / 1000).toFixed(1) + ' 秒'}</time>}
        </div>;
      })}
    </details>}
    {!active && reply.status !== 'complete' && completed > 0 && <small className="run-result">
      已完成 {completed} 项操作{reply.memoryChanges?.length ? '，已生效的记忆变更保留，重试不会重复写入' : ''}。</small>}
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
