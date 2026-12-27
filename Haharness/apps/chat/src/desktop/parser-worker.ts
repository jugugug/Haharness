import { parentPort } from 'node:worker_threads';
import { parseDocument } from './documents.js';

interface ParseRequest {
  readonly id: number;
  readonly name: string;
  readonly data: ArrayBuffer;
}

parentPort?.on('message', (request: ParseRequest) => {
  void (async () => {
    try {
      const segments = await parseDocument(request.name, new Uint8Array(request.data));
      parentPort!.postMessage({ id: request.id, segments });
    } catch (error) {
      parentPort!.postMessage({
        id: request.id,
        error: error instanceof Error ? error.message : '无法解析文件。',
      });
    }
  })();
});
