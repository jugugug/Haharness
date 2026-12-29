import { useEffect, useState } from 'react';
import { Check, ChevronRight, Circle, CircleAlert, ListChecks, LoaderCircle, Minus, ShieldQuestion } from 'lucide-react';
import { normalizeTasks, summarizeTask, type TaskSnapshot, type TaskStep } from '@haharness/ability';
import { revisionsOf, type Intervention, type Message, type Note, type Progress } from '../src/desktop/protocol.js';
import { Source } from './memory.js';
import { Link } from './answers.js';
import './execution.css';

function Approval({ approval, send }: {
  approval: NonNullable<Progress['approval']>; send: (command: Intervention) => Promise<boolean>;
}) {
  const [note, show] = useState<Note | null>();
  const [valid, setValid] = useState<boolean>();
  useEffect(() => {
    if ('choice' in approval) return;
    let current = true;
    if ('memory' in approval) {
      setValid(undefined);
      window.chat.notebook().then((state) => {
        if (!current) return;
        const revOk = state.revision === approval.memory.revision;
        const noteOk = approval.memory.note === undefined ||
          state.notes.some((n) => n.id === approval.memory.note && n.updated === approval.memory.updated);
        setValid(revOk && noteOk);
      }).catch(() => { if (current) setValid(false); });
      return () => { current = false; };
    }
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
      <button onClick={() => void send({ type: 'reject', ticket: approval.ticket })}>拒绝</button>
      <button className="accept" onClick={() => void send({ type: 'approve', ticket: approval.ticket })}>允许本次任务</button>
    </div>
  </section>;
  if ('memory' in approval) {
    const m = approval.memory;
    const isAbout = m.action === 'update_about';
    const isClear = isAbout && !m.after;
    const heading = isClear
      ? '允许清空「关于你」简介吗？'
      : isAbout
        ? (m.before ? '允许更新「关于你」简介吗？' : '允许保存「关于你」简介吗？')
        : m.action === 'update'
          ? '允许更新这条个人记忆吗？'
          : '允许保存这条个人记忆吗？';
    const acceptLabel = isClear ? '允许本次清空' : m.before ? '允许本次更新' : '允许本次保存';
    return <section className="approval" role="region" aria-label="记忆变更确认">
      <strong><ShieldQuestion/>{heading}</strong>
      {valid === false && <p>原记录已变化，请拒绝并重新核对。</p>}
      {valid !== false && <>
        {m.before && <><small>原内容</small><p>{m.before}</p></>}
        {m.after
          ? <><small>{m.before ? '更新后' : '保存内容'}</small><p>{m.after}</p></>
          : <span>将清空「关于你」简介，不影响自定义指令、按需记忆和原始对话。</span>}
      </>}
      <span>{isAbout ? '仅经你确认后才会更新「关于你」简介。' : '仅经你确认后才会写入按需记忆，之后可在设置中随时修改或删除。'}</span>
      <div>
        <button onClick={() => void send({ type: 'reject', ticket: approval.ticket })}>拒绝</button>
        <button className="accept" disabled={valid !== true} onClick={() => void send({ type: 'approve', ticket: approval.ticket })}>{acceptLabel}</button>
      </div>
    </section>;
  }
  return <section className="approval">
    <strong><ShieldQuestion/>允许删除这条个人记忆吗？</strong>
    <p>{note?.text ?? (note === null ? '原记录已变化，请拒绝并重新核对。' : '正在核对记录…')}</p>
    {note?.evidence && note.evidence !== note.text && <small>原话依据：“{note.evidence}”</small>}
    <span>仅删除这一条，之后的对话将不再使用它，也不会从旧依据恢复。原聊天记录仍保留。</span>
    <div>
      <button onClick={() => void send({ type: 'reject', ticket: approval.ticket })}>拒绝</button>
      <button className="accept" disabled={!note} onClick={() => void send({ type: 'approve', ticket: approval.ticket })}>允许本次删除</button>
    </div>
  </section>;
}

export function ApprovalBar({ thread, reply }: { thread: string; reply: Message }) {
  const [error, warn] = useState('');
  const run = reply.run;
  if (!run?.approval || reply.status !== 'generating') return null;
  async function send(command: Intervention) {
    try {
      await window.chat.control(thread, run!.id, command);
      warn('');
      return true;
    } catch {
      warn('操作未生效，请核对当前任务状态。');
      return false;
    }
  }
  return <div className="column run-controls">
    <Approval key={run.approval.ticket} approval={run.approval} send={send}/>
    {error && <small className="error" role="alert">{error}</small>}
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
  const revised = current.revision < revisionsOf(reply).length;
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
  const revList = revisionsOf(reply);
  function divider(index: number) {
    if (!revisions) return null;
    return rounds.filter(r => r.startAction === index).map(round => {
      const old = rounds[rounds.indexOf(round) - 1];
      return <div className="revision-row" key={round.revision}>
        {old?.recovery && <small>{old.recoveryInterrupted ? '恢复已被新要求中断' : '此前已尝试恢复'}</small>}
        <strong>{old ? '修订 ' + round.revision : '原始要求'}</strong>
        <span> · {round.step} 步 · {round.calls} 次工具调用{old && ' · 已更新执行预算'}</span>
        {old && <p>{revList.slice(old.applied, round.applied).map((r) => r.text).join(' · ')}</p>}
      </div>;
    });
  }
  const failed = reply.status === 'error';
  const showRunLog = actions.length > 0 || !!progress?.excess?.length || !!recovered || failed || !!progress?.resumed;
  const count = reply.evidence?.filter(s => s.found).length ?? 0;
  const completed = actions.filter((a) => a.status === 'success').length;
  return <>
    {progress?.research && <div className="research-progress">
      <strong>深度研究</strong>
      <span>网页来源 {reply.pages?.length ?? 0} · 读取摘要 {reply.evidence?.filter(s => s.kind === 'web' && s.read).length ?? 0}</span>
      <span title="匹配只说明摘录出现在链接摘要中，不代表事实已证实">发现 {progress.research.records} · 摘录匹配 {progress.research.matched} · 涉及 {progress.research.domains} 个域名</span>
    </div>}
    {tasks.length > 0 && <TaskPanel reply={reply} tasks={tasks}/>}
    {showRunLog && <details className="tool-log run-log" open={active}>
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
          <strong>{a.title}</strong>
          {a.auxiliary && <span className="aux-badge">辅助 · {a.auxiliary}{a.tokens !== undefined ? ` · ${a.tokens} tok` : ''}</span>}
          <span>{a.query && <b>“{a.query}” · </b>}<span>{waiting ? '等待确认' : a.status === 'pending' && !running ? '未完成' : a.summary}</span></span>
          {a.elapsed !== undefined && <time>{a.elapsed < 1000 ? a.elapsed + ' ms' : (a.elapsed / 1000).toFixed(1) + ' 秒'}</time>}
        </div></div>;
      })}
      {divider(actions.length)}
      {progress?.excess?.map((e, i) => <div key={i} className="tool-step recovery-step"><CircleAlert/>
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
          <Link url={page.url}>{page.title}</Link> : <span>{note ? `记忆 · ${note.text.slice(0, 60)}` : '记录已变化或不可用'}</span>}
        <small>{[s.found && '候选', s.read && '已读', s.cited && '已引用'].filter(Boolean).join(' · ')}</small>
      </div>;
    })}
  </details>;
}
