import { useEffect, useState } from 'react';
import { ShieldQuestion } from 'lucide-react';
import type { Intervention, Message, Note, Progress } from '../src/desktop/protocol.js';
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
    <p>{approval.reason}</p>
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
  return <section className="approval" role="region" aria-label="记忆删除确认">
    <strong><ShieldQuestion/>允许删除这条个人记忆吗？</strong>
    <p>{note?.text ?? (note === null ? '原记录已变化，请拒绝并重新核对。' : '正在核对记录…')}</p>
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
