import electron = require('electron');
import type { Desktop, Thread } from './protocol.js';

const { contextBridge, ipcRenderer } = electron;
const desktop: Desktop = {
  accountStatus: () => ipcRenderer.invoke('chat:accountStatus'),
  accountVerify: (apiKey) => ipcRenderer.invoke('chat:accountVerify', apiKey),
  accountSave: (apiKey) => ipcRenderer.invoke('chat:accountSave', apiKey),
  accountRefresh: () => ipcRenderer.invoke('chat:accountRefresh'),
  accountDelete: (options) => ipcRenderer.invoke('chat:accountDelete', options),
  imageSearchByImage: (opId, input) => ipcRenderer.invoke('chat:imageSearch', opId, input),
  recognizeOcr: (opId, input) => ipcRenderer.invoke('chat:ocr', opId, input),
  transcribeAudio: (opId, input) => ipcRenderer.invoke('chat:asr', opId, input),
  synthesizeSpeech: (opId, input) => ipcRenderer.invoke('chat:tts', opId, input),
  setMicArmed: (armed) => ipcRenderer.invoke('chat:micArm', armed),
  cancelMediaOp: (opId) => ipcRenderer.invoke('chat:cancelMedia', opId),
  choices: query => ipcRenderer.invoke('chat:choices', query),
  diagnostic: (run) => ipcRenderer.invoke('chat:diagnostic', run),
  copyText: (value) => ipcRenderer.invoke('chat:copy', value),
  notebook: () => ipcRenderer.invoke('chat:notebook'),
  change: (revision, mutation) => ipcRenderer.invoke('chat:change', revision, mutation),
  parseFile: (name, bytes) => ipcRenderer.invoke('chat:parse', name, bytes),
  annotate: (id, source, change) => ipcRenderer.invoke('chat:annotate', id, source, change),
  detach: (id, source, index, revision) => ipcRenderer.invoke('chat:detach', id, source, index, revision),
  list: () => ipcRenderer.invoke('chat:list'),
  ask: (id, action, request = crypto.randomUUID()) => ipcRenderer.invoke('chat:ask', id, action, request),
  control: (id, run, action) => ipcRenderer.invoke('chat:control', id, run, action),
  stop: (id) => ipcRenderer.invoke('chat:stop', id),
  rename: (id, title, options) => ipcRenderer.invoke('chat:rename', id, title, options),
  openLink: (url) => ipcRenderer.invoke('chat:open', url),
  exportMarkdown: (id) => ipcRenderer.invoke('chat:export', id),
  remove: (id) => ipcRenderer.invoke('chat:remove', id),
  onStart(listener) {
    const handler = (_event: unknown, thread: Thread, request: string) => listener(thread, request);
    ipcRenderer.on('chat:start', handler);
    return () => { ipcRenderer.off('chat:start', handler); };
  },
  onDelta(listener) {
    const handler = (_event: unknown, id: string, text: string, request: string) => listener(id, text, request);
    ipcRenderer.on('chat:delta', handler);
    return () => { ipcRenderer.off('chat:delta', handler); };
  },
};
contextBridge.exposeInMainWorld('chat', desktop);
