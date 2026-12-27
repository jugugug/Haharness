import { Worker } from 'node:worker_threads';
import type { Segment } from './protocol.js';

interface WorkerReply {
  readonly id: number;
  readonly segments?: Segment[];
  readonly error?: string;
}

const canvasExtRe = /\.(?:pdf|png|jpe?g|webp|gif)$/i;

let pending = Promise.resolve();
let activeWorker: Worker | null = null;
let nextId = 1;
let canvasPin: Promise<void> | undefined;

/**
 * 在 Windows 上，若 @napi-rs/canvas 仅在短命或可终止的 worker_threads 中加载，
 * Worker 退出时 Node 会释放原生模块句柄，Windows 随即卸载 skia.win32-x64-msvc.node；
 * 若 Skia 内部后台线程或解码收尾仍访问已卸载模块，进程将触发 0xC0000005 原生崩溃。
 * 仅在首次解析图片或 PDF 时在父进程按需固定句柄（纯文本/Office 零开销），
 * 并复用常驻串行 Worker，避免反复加载与卸载原生 Skia 模块。
 */
function ensureCanvasPinned(name: string): Promise<void> | undefined {
  if (!canvasExtRe.test(name)) return undefined;
  canvasPin ??= import('@napi-rs/canvas').then(
    () => undefined,
    () => { canvasPin = undefined; },
  );
  return canvasPin;
}

function getWorker(): Worker {
  if (activeWorker) return activeWorker;
  const worker = new Worker(new URL('./parser-worker.js', import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  });
  worker.unref();
  worker.once('exit', () => {
    if (activeWorker === worker) activeWorker = null;
  });
  activeWorker = worker;
  return worker;
}

export function parseLocal(name: string, data: unknown): Promise<Segment[]> {
  if (!(data instanceof ArrayBuffer) || data.byteLength > 10 * 1024 * 1024)
    throw new Error('单个文件最多 10 MB，请拆分后添加。');

  // 依次处理，避免多份大文件同时解压或渲染。只向解析线程交付内容，不传磁盘路径。
  let barrier = Promise.resolve();
  const task = pending.then(async () => {
    await ensureCanvasPinned(name);
    const worker = getWorker();
    const reqId = nextId++;
    worker.ref();

    return new Promise<Segment[]>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
      };
      const killWorker = () => {
        if (activeWorker === worker) activeWorker = null;
        barrier = worker.terminate().then(() => undefined, () => undefined);
      };
      const finish = (err?: Error, segments?: Segment[]) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve(segments!);
      };
      const onMessage = (reply: WorkerReply) => {
        if (!reply || reply.id !== reqId) return;
        worker.unref();
        if (reply.error) finish(new Error(reply.error));
        else finish(undefined, reply.segments ?? []);
      };
      const onError = () => {
        killWorker();
        finish(new Error('文件解析失败，请转为文本后重试。'));
      };
      const onExit = () => {
        if (activeWorker === worker) activeWorker = null;
        finish(new Error('解析中断，请拆分或转换文件。'));
      };
      const timer = setTimeout(() => {
        killWorker();
        finish(new Error('文件解析超时，请拆分后重试。'));
      }, 20_000);

      worker.on('message', onMessage);
      worker.once('error', onError);
      worker.once('exit', onExit);
      try {
        worker.postMessage({ id: reqId, name, data }, [data]);
      } catch {
        killWorker();
        finish(new Error('文件解析失败，请转为文本后重试。'));
      }
    });
  });

  pending = task.then(() => barrier, () => barrier);
  return task;
}

export function disposeLocalParser(): Promise<void> {
  const done = pending.then(async () => {
    const target = activeWorker;
    activeWorker = null;
    if (target) {
      await target.terminate().catch(() => {});
    }
  });
  pending = done.catch(() => {});
  return done;
}
