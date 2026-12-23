import { useEffect, useState } from 'react';
import type { Desktop, Thread, Turn } from '../src/desktop/protocol.js';

declare global {
  interface Window { chat: Desktop }
}

export function useChat() {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [active, select] = useState('');
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState('');
  const current = threads.find((thread) => thread.id === active);

  function updateLast(id: string, edit: (turn: Turn) => Turn) {
    setThreads((all) => all.map((thread) => {
      const last = thread.turns.at(-1);
      if (thread.id !== id || last?.status !== 'generating') return thread;
      return { ...thread, turns: [...thread.turns.slice(0, -1), edit(last)] };
    }));
  }

  useEffect(() => {
    window.chat.list().then((all) => {
      setThreads(all);
      setReady(true);
    }).catch(() => setNotice('无法读取本地会话，请重启应用。'));
    return window.chat.onDelta((id, text) => {
      updateLast(id, (turn) => ({ ...turn, answer: turn.answer + text }));
    });
  }, []);

  async function send(question: string) {
    if (!ready || !question || current?.turns.at(-1)?.status === 'generating') return;
    const id = current?.id ?? crypto.randomUUID();
    const turn: Turn = { question, answer: '', status: 'generating' };
    const thread: Thread = {
      id, title: current?.title ?? question.replace(/\s+/g, ' ').slice(0, 60),
      updated: Date.now(), turns: [...(current?.turns ?? []), turn],
    };
    select(id);
    setThreads((all) => [thread, ...all.filter((item) => item.id !== id)]);
    try {
      const final = await window.chat.ask(id, question);
      updateLast(id, () => final);
    } catch {
      updateLast(id, (last) => ({ ...last, status: 'error', error: '本轮未保存，请检查本地存储。' }));
    }
  }

  async function rename(id: string, title: string) {
    await window.chat.rename(id, title);
    setThreads((all) => all.map((t) => t.id === id ? { ...t, title } : t));
  }

  async function remove(id: string) {
    await window.chat.remove(id);
    setThreads((all) => all.filter((t) => t.id !== id));
    if (active === id) select('');
  }

  return { threads, current, ready, select, send, rename, remove, notice, setNotice };
}
