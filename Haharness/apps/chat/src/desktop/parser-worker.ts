import { parentPort, workerData } from 'node:worker_threads';
import { parseDocument } from './documents.js';

try {
  const segments = await parseDocument(workerData.name, new Uint8Array(workerData.data));
  parentPort!.postMessage({ segments });
} catch (error) {
  parentPort!.postMessage({ error: error instanceof Error ? error.message : '无法解析文件。' });
}
