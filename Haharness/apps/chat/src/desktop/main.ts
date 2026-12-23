import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '../runtime.js';
import { Conversations } from './conversations.js';

app.setName('Haharness');
const page = pathToFileURL(join(app.getAppPath(), 'ui', 'index.html')).href;

function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error('无效文本');
  return value.trim();
}

function threadId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/.test(value)) throw new Error('无效会话');
  return value;
}

function openWindow() {
  const window = new BrowserWindow({
    width: 1220, height: 810, minWidth: 600, minHeight: 480,
    title: 'Haharness', backgroundColor: '#ffffff', show: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#555555', height: 42 },
    webPreferences: {
      preload: join(import.meta.dirname, 'preload.cjs'),
      nodeIntegration: false, contextIsolation: true, sandbox: true,
    },
  });
  window.removeMenu();
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));

  let runtime: ReturnType<typeof createRuntime> | undefined;
  const chats = new Conversations(join(app.getPath('userData'), 'chats.sqlite'),
    () => runtime ??= createRuntime());
  function handle(channel: string, run: (...args: unknown[]) => unknown) {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (event.sender !== contents || event.senderFrame !== contents.mainFrame ||
          event.senderFrame.url !== page) throw new Error('无效页面');
      return run(...args);
    });
  }
  handle('chat:list', () => chats.list());
  handle('chat:rename', (id, title) => chats.rename(threadId(id), text(title, 80)));
  handle('chat:remove', (id) => chats.remove(threadId(id)));
  handle('chat:stop', (id) => chats.stop(threadId(id)));
  handle('chat:ask', (id, question) => chats.ask(threadId(id), text(question, 100_000), (delta) => {
    if (!contents.isDestroyed()) contents.send('chat:delta', id, delta);
  }));
  window.once('closed', () => chats.close());
  window.once('ready-to-show', () => window.show());
  void window.loadURL(page);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(openWindow);
}
