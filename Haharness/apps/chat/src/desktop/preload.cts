import electron = require('electron');
import type { Desktop, Thread } from './protocol.js';

const { contextBridge, ipcRenderer } = electron;
const desktop: Desktop = {
  notebook: () => ipcRenderer.invoke('chat:notebook'),
  change: (revision, mutation) => ipcRenderer.invoke('chat:change', revision, mutation),
  parseFile: (name, bytes) => ipcRenderer.invoke('chat:parse', name, bytes),
  detach: (id, source, index) => ipcRenderer.invoke('chat:detach', id, source, index),
  list: () => ipcRenderer.invoke('chat:list'),
  ask: (id, action) => ipcRenderer.invoke('chat:ask', id, action),
  control: (id, run, action) => ipcRenderer.invoke('chat:control', id, run, action),
  stop: (id) => ipcRenderer.invoke('chat:stop', id),
  rename: (id, title, options) => ipcRenderer.invoke('chat:rename', id, title, options),
  openLink: (url) => ipcRenderer.invoke('chat:open', url),
  exportMarkdown: (id) => ipcRenderer.invoke('chat:export', id),
  remove: (id) => ipcRenderer.invoke('chat:remove', id),
  onStart(listener) {
    const handler = (_event: unknown, thread: Thread) => listener(thread);
    ipcRenderer.on('chat:start', handler);
    return () => { ipcRenderer.off('chat:start', handler); };
  },
  onDelta(listener) {
    const handler = (_event: unknown, id: string, text: string) => listener(id, text);
    ipcRenderer.on('chat:delta', handler);
    return () => { ipcRenderer.off('chat:delta', handler); };
  },
};
contextBridge.exposeInMainWorld('chat', desktop);
