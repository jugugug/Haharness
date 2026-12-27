import { useCallback, useEffect, useRef, useState } from 'react';
import type { Annotation, Action, Desktop, Organization, RunOutcome, Thread } from '../src/desktop/protocol.js';

declare global {
  interface Window { chat: Desktop }
}

export function useChat() {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [active, select] = useState('');
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState('');
  const [outcomes, setOutcomes] = useState<Record<string, RunOutcome>>({});
  const running = useRef(new Map<string, string>());
  const current = threads.find((thread) => thread.id === active);

  useEffect(() => {
    window.chat.list().then((all) => {
      setThreads(all);
      setReady(true);
    }).catch(() => setNotice('无法读取本地会话，请重启应用。'));
    const start = window.chat.onStart((thread, request) => {
      if (running.current.get(thread.id) !== request) return;
      setThreads((all) => [thread, ...all.filter((t) => t.id !== thread.id)]);
    });
    const delta = window.chat.onDelta((id, text, request) => {
      if (running.current.get(id) !== request) return;
      setThreads((all) => all.map((thread) => {
        if (thread.id !== id) return thread;
        const last = thread.messages.at(-1);
        if (last?.status !== 'generating') return thread;
        return { ...thread, messages: [...thread.messages.slice(0, -1),
          { ...last, content: last.content + text }] };
      }));
    });
    return () => { start(); delta(); };
  }, []);

  const run = useCallback(async (action: Action, destination = active, createdId?: string) => {
    if (!ready || running.current.has(destination) || (!destination && action.type !== 'send')) return false;
    const id = destination || createdId || crypto.randomUUID();
    const token = crypto.randomUUID();
    running.current.set(id, token);
    if (!destination) select(id);
    setNotice('');
    try {
      const result = await window.chat.ask(id, action, token);
      setThreads((all) => [result.thread, ...all.filter((t) => t.id !== id)]
        .sort((a, b) => b.updated - a.updated));
      if (result.outcome) {
        const fin = result.outcome;
        setOutcomes((all) => ({ ...all, [fin.runId]: fin }));
      }
      if (result.notice) setNotice(result.notice);
      return true;
    } catch (err) {
      const raw = err instanceof Error ? err.message.split('Error: ').at(-1)!.trim() : '';
      setNotice(raw && raw !== 'Error' ? raw : '无法执行操作，请检查本地存储或稍后重试。');
      if (!destination) select((value) => value === id ? '' : value);
      return false;
    } finally {
      running.current.delete(id);
    }
  }, [active, ready]);

  async function rename(id: string, title: string, options: Organization) {
    await window.chat.rename(id, title, options);
    setThreads((all) => all.map((t) => t.id === id ? { ...t, title, ...options } : t));
  }

  async function remove(id: string) {
    await window.chat.remove(id);
    setThreads((all) => all.filter((t) => t.id !== id));
    if (active === id) select('');
  }

  const annotate = useCallback(async (source: string, change: Annotation) => {
    try {
      const next = await window.chat.annotate(active, source, change);
      setThreads((all) => all.map((thread) => thread.id === active ? next : thread));
    } catch { setNotice('标记失败，请选择原文中连续的 1–1,200 字，并等待当前任务结束。'); }
  }, [active]);

  const detach = useCallback(async (source: string, index: number, revision?: string) => {
    try {
      const next = await window.chat.detach(active, source, index, revision);
      setThreads((all) => [next, ...all.filter((t) => t.id !== active)]);
    } catch { setNotice('暂时无法删除资料，请等当前回复完成后重试。'); }
  }, [active]);

  return { annotate, detach, threads, outcomes, active, current, ready, select, run, rename, remove, notice, setNotice };
}
