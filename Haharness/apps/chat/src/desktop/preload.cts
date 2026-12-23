import electron = require('electron');
import type { Desktop } from './protocol.js';

const { contextBridge, ipcRenderer } = electron;
const desktop: Desktop = {
  list: () => ipcRenderer.invoke('chat:list'),
  ask: (id, question) => ipcRenderer.invoke('chat:ask', id, question),
  stop: (id) => ipcRenderer.invoke('chat:stop', id),
  rename: (id, title) => ipcRenderer.invoke('chat:rename', id, title),
  remove: (id) => ipcRenderer.invoke('chat:remove', id),
  onDelta(listener) {
    const handler = (_event: unknown, id: string, text: string) => listener(id, text);
    ipcRenderer.on('chat:delta', handler);
    return () => { ipcRenderer.off('chat:delta', handler); };
  },
};
contextBridge.exposeInMainWorld('chat', desktop);
