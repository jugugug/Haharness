/** 网络分块可能截断 UTF-8 字符、换行符或 JSON。只在完整事件到达后交给模型解析。 */
export async function* readEvents(body: NonNullable<Response['body']>, signal?: AbortSignal): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const reader = body.getReader();
  let finished = false;
  let cancelled = false;
  const cancel = () => {
    if (finished || cancelled) return;
    cancelled = true;
    void reader.cancel().catch(() => {});
  };
  if (signal?.aborted) {
    cancel();
    reader.releaseLock();
    return;
  }
  signal?.addEventListener('abort', cancel, { once: true });
  let buffer = '';
  let data: string[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      if (signal?.aborted) break;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        if (line === '') {
          if (data.length) yield data.join('\n');
          data = [];
        } else if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''));
        }
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
