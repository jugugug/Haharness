import { Worker } from 'node:worker_threads';
import type { Segment } from './protocol.js';

let pending = Promise.resolve();
export function parseLocal(name: string, data: unknown) {
  if (!(data instanceof ArrayBuffer) || data.byteLength > 10 * 1024 * 1024)
    throw new Error('单个文件最多 10 MB，请拆分后添加。');
  // 依次处理，避免多份大文件同时解压或渲染。只向解析线程交付内容，不传磁盘路径。
  const task = pending.then(() => new Promise<Segment[]>((resolve, reject) => {
    const worker = new Worker(new URL('./parser-worker.js', import.meta.url), {
      workerData: { name, data }, transferList: [data], resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    const timer = setTimeout(() => {
      reject(new Error('文件解析超时，请拆分后重试。'));
      void worker.terminate();
    }, 20_000);
    worker.once('message', (reply: { segments: Segment[]; error?: string }) => {
      clearTimeout(timer);
      if (reply.error) reject(new Error(reply.error));
      else resolve(reply.segments);
    });
    worker.once('error', () => reject(new Error('文件解析失败，请转为文本后重试。')));
    worker.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('解析中断，请拆分或转换文件。'));
    });
  }));
  pending = task.then(() => {}, () => {});
  return task;
}
