import { memo, useRef, useState } from 'react';
import type { Message, Thread } from '../src/desktop/protocol.js';

function hasReport(message: Message) {
  return message.role === 'assistant' && (message.context || message.totalTokens !== undefined || !!message.omitted);
}

function summary(reply: Message) {
  const info = reply.context;
  if (info) return '上下文 · 预计 ' + info.used.toLocaleString() + ' / ' + info.available.toLocaleString();
  if (reply.totalTokens !== undefined) return '用量 · ' + reply.totalTokens.toLocaleString() + ' tokens';
  return '上下文 · 省略 ' + reply.omitted + ' 轮';
}

function Report({ reply, jump }: { reply: Message; jump: (id: string) => void }) {
  const info = reply.context;
  if (!info) return <>
    <span>{summary(reply)}</span>
    {!!reply.omitted && <span>本次未带入 {reply.omitted} 轮历史，本地记录仍保留</span>}
  </>;
  const extracted = new Set(info.excerpts.map((e) => e.source));
  const leftOut = info.omitted.filter((id) => !extracted.has(id));
  return <>
    <span>{summary(reply)}</span>
    <meter aria-label="预计上下文用量" max={info.available} value={info.used}/>
    <span>末次请求 · 输入{info.actual !== undefined ? '实测 ' + info.actual.toLocaleString() : '用量未返回'} · 输出预留 {info.reserve.toLocaleString()} tokens</span>
    {reply.totalTokens !== undefined && <span>本轮总用量 · {reply.totalTokens.toLocaleString()} tokens</span>}
    <span>含指令、工具与资料估算 · 文本校准 ×{info.factor.toFixed(2)}
      {!!reply.compressed && ' · 缩减 ' + reply.compressed + ' 条工具结果'}</span>
    {info.decision && <button onClick={() => jump(info.decision!)}>已带入固定决定 ↗</button>}
    {info.plan && <span>已带入上轮计划与进度</span>}
    {!!info.omitted.length && <span>{info.excerpts.length} 轮摘录，{leftOut.length} 轮省略</span>}
    {info.excerpts.map(({ source, text }) => <button key={source} onClick={() => jump(source)}>原话摘录 ↗　{text}</button>)}
    {!!leftOut.length && <span>未带入的轮次
      {leftOut.map((source, i) => <button key={source} onClick={() => jump(source)}>查看第 {i + 1} 处 ↗</button>)}</span>}
  </>;
}

// 仅在展开时列出历史报告。未收到新一轮的报告时，明确标注展示的是上次用量。
export const ContextInfo = memo(function ContextInfo({ thread, jump }: {
  thread: Thread; jump: (id: string) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [selected, select] = useState('');
  const latest = thread.messages.findLast(hasReport);
  if (!latest) return <footer/>;
  const reports = open ? thread.messages.filter(hasReport) : [];
  const reply = reports.find((m) => m.id === selected) ?? latest;
  return <footer className="context-info">
    <button popoverTarget="context-report" title="查看上下文用量">
      {latest !== thread.messages.at(-1) && '上次'}{summary(latest)}
    </button>
    <div ref={panel} id="context-report" popover="auto" onToggle={(e) => {
      setOpen(e.newState === 'open');
      if (e.newState === 'closed') select('');
    }}>
      {open && <>
        {reports.length > 1 && <select aria-label="查看轮次" value={reply.id} onChange={(e) => select(e.target.value)}>
          {thread.messages.map((m, i) => hasReport(m) && <option key={m.id} value={m.id}>
            第 {(i + 1) / 2} 轮{m === latest ? ' · 最近' : ''}
          </option>)}
        </select>}
        <Report key={reply.id} reply={reply} jump={(source) => {
          panel.current?.hidePopover();
          jump(source);
        }}/>
      </>}
    </div>
  </footer>;
});
