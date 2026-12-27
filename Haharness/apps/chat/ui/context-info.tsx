import { memo, useRef, useState } from 'react';
import type { Message, ReasoningEffort, Thread } from '../src/desktop/protocol.js';

const effortNames: Record<ReasoningEffort, string> = {
  off: '关闭',
  low: '低',
  high: '高',
  max: '最高',
};

function formatModelName(id?: string): string {
  if (id === 'deepseek-v4-pro') return 'DeepSeek Pro';
  if (id === 'deepseek-flash') return 'DeepSeek Flash';
  return id || 'DeepSeek Flash';
}

function hasReport(message: Message) {
  return message.role === 'assistant' && (
    message.context || message.totalTokens !== undefined || !!message.omitted || !!message.requestedModel || !!message.model
  );
}

function summary(reply: Message) {
  const info = reply.context;
  if (info) return '上下文 · 预计 ' + info.used.toLocaleString() + ' / ' + info.available.toLocaleString();
  if (reply.totalTokens !== undefined) return '用量 · ' + reply.totalTokens.toLocaleString() + ' tokens';
  if (reply.omitted) return '上下文 · 省略 ' + reply.omitted + ' 轮';
  return '回答详情 · ' + formatModelName(reply.requestedModel ?? reply.model);
}

function ModelMeta({ reply }: { reply: Message }) {
  const requested = reply.requestedModel
    ? formatModelName(reply.requestedModel)
    : reply.model
      ? formatModelName(reply.model)
      : 'DeepSeek Flash（旧版兼容）';
  const confirmed = reply.model ? `服务端返回 ${reply.model}` : '服务端未返回模型标识';
  const requestedThinking = reply.thinkingEffort !== undefined
    ? effortNames[reply.thinkingEffort]
    : reply.thinking
      ? '开启（旧版未记录强度）'
      : '关闭';
  const confirmedThinking = reply.thinkingConfirmed
    ? '已确认思考流'
    : reply.thinking
      ? '未确认思考流'
      : '未开启';
  const auxActions = reply.actions?.filter((a) => a.auxiliary) ?? [];
  const auxSummary = auxActions.length
    ? Array.from(auxActions.reduce((map, a) => {
        const key = a.auxiliary!;
        const prev = map.get(key) ?? { count: 0, tokens: 0 };
        map.set(key, { count: prev.count + 1, tokens: prev.tokens + (a.tokens ?? 0) });
        return map;
      }, new Map<string, { count: number; tokens: number }>()), ([name, stat]) =>
        `${name} ×${stat.count}${stat.tokens > 0 ? `（${stat.tokens.toLocaleString()} tok）` : ''}`).join(' · ')
    : '';
  return <>
    <span>模型 · 请求 {requested} · {confirmed}</span>
    <span>思考 · 请求 {requestedThinking} · {confirmedThinking}</span>
    {auxSummary && <span>辅助服务 · {auxSummary}</span>}
  </>;
}

function Report({ reply, jump }: { reply: Message; jump: (id: string) => void }) {
  const info = reply.context;
  if (!info) return <>
    <ModelMeta reply={reply}/>
    <span>{summary(reply)}</span>
    {!!reply.omitted && <span>本次未带入 {reply.omitted} 轮历史，本地记录仍保留</span>}
  </>;
  const extracted = new Set(info.excerpts.map((e) => e.source));
  const leftOut = info.omitted.filter((id) => !extracted.has(id));
  return <>
    <ModelMeta reply={reply}/>
    <span>{summary(reply)}</span>
    <meter aria-label="预计上下文用量" max={info.available} value={info.used}/>
    <span>末次请求 · 输入{info.actual !== undefined ? '实测 ' + info.actual.toLocaleString() : '用量未返回'} · 输出预留 {info.reserve.toLocaleString()} tokens</span>
    {reply.totalTokens !== undefined && <span>本轮总用量 · {reply.totalTokens.toLocaleString()} tokens</span>}
    {(reply.cacheHitTokens !== undefined || reply.cacheMissTokens !== undefined) && <span>
      服务端缓存 · 命中 {reply.cacheHitTokens !== undefined ? reply.cacheHitTokens.toLocaleString() : '未知'}
      {' · '}未命中 {reply.cacheMissTokens !== undefined ? reply.cacheMissTokens.toLocaleString() : '未知'} tokens（仅服务端统计，与本地记忆和历史权限无关）
    </span>}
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
