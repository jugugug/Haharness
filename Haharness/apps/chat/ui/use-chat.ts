import { useCallback, useEffect, useRef, useState } from 'react';
import type { Action, Desktop, Organization, Thread } from '../src/desktop/protocol.js';

declare global {
  interface Window { chat: Desktop }
}

export function useChat() {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [active, select] = useState('');
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState('');
  const running = useRef(new Set<string>());
  const current = threads.find((thread) => thread.id === active);

  useEffect(() => {
    window.chat.list().then((all) => {
      setThreads(all);
      setReady(true);
    }).catch(() => setNotice('无法读取本地会话，请重启应用。'));
    const start = window.chat.onStart((thread) => {
      setThreads((all) => [thread, ...all.filter((t) => t.id !== thread.id)]);
    });
    const delta = window.chat.onDelta((id, text) => {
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

  const run = useCallback(async (action: Action, destination = active) => {
    if (!ready || running.current.has(destination) || (!destination && action.type !== 'send')) return false;
    const id = destination || crypto.randomUUID();
    running.current.add(id);
    if (!destination) select(id);
    setNotice('');
    try {
      const result = await window.chat.ask(id, action);
      setThreads((all) => [result.thread, ...all.filter((t) => t.id !== id)]
        .sort((a, b) => b.updated - a.updated));
      if (result.notice) setNotice(result.notice);
      return true;
    } catch {
      setNotice('无法执行操作，请检查本地存储或稍后重试。');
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

  const detach = useCallback(async (source: string, index: number) => {
    try {
      const next = await window.chat.detach(active, source, index);
      setThreads((all) => [next, ...all.filter((t) => t.id !== active)]);
    } catch { setNotice('暂时无法删除资料，请等当前回复完成后重试。'); }
  }, [active]);

  return { detach, threads, active, current, ready, select, run, rename, remove, notice, setNotice };
}
