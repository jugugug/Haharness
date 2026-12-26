import { abilities } from './abilities.js';
import { mentionChoices } from '@haharness/ability';
import { parseLocal } from './parse-local.js';
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '../runtime.js';
import type { Action, Mutation } from './protocol.js';
import { publicUrl } from './protocol.js';
import { Conversations } from './conversations.js';

app.setName('Haharness');
if (process.platform === 'win32') app.setAppUserModelId('Haharness.Chat');
const page = pathToFileURL(join(app.getAppPath(), 'ui', 'index.html')).href;

function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error('无效文本');
  return value.trim();
}

function threadId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/.test(value)) throw new Error('无效会话');
  return value;
}

function parseAction(value: unknown): Action {
  if (!value || typeof value !== 'object') throw new Error('无效操作');
  const { type, target, question } = value as Record<string, unknown>;
  switch (type) {
    case 'send': {
      const list = 'materials' in value ? value.materials : [];
      if (!Array.isArray(list) || list.length > 16) throw new Error('附带资料过多');
      if (list.filter((m) => m?.imageUrl).length > 4) throw new Error('单次最多 4 张图片');
      const materials = list.map((m) => {
        if (!m || typeof m.text !== 'string' || !m.text.trim() || m.text.length > 12000 || m.text.includes('\0'))
          throw new Error('无效的附带资料');
        if (m.imageUrl !== undefined && (typeof m.imageUrl !== 'string' || m.imageUrl.length > 4_000_000 ||
            !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(m.imageUrl))) throw new Error('图片无效');
        return { ...(m.reusable === true && !m.message && { reusable: true }), ...(m.imageUrl && { imageUrl: m.imageUrl as string }),
          ...(m.location !== undefined && { location: text(m.location, 200) }),
          title: text(m.title, 160), text: m.text as string,
          ...(m.message !== undefined && { message: threadId(m.message) }) };
      });
      if (materials.reduce((n, m) => n + m.text.length, 0) > 12000) throw new Error('附带资料过长');
      return { type, ...('mentions' in value && { mentions: value.mentions as import('./protocol.js').Mention[] }), ...('skipFiles' in value && value.skipFiles === true && { skipFiles: true }), question: text(question, 100_000), materials, web: 'web' in value && value.web === true,
        thinking: 'thinking' in value && value.thinking === true };
    }
    case 'edit': return { type, target: threadId(target), question: text(question, 100_000) };
    case 'resume':
    case 'continue':
    case 'regenerate':
    case 'retry': return { type, target: threadId(target) };
    default: throw new Error('无效操作');
  }
}

function openWindow() {
  const window = new BrowserWindow({
    width: 1220, height: 810, minWidth: 600, minHeight: 480,
    title: 'Haharness', backgroundColor: '#ffffff', show: false,
    icon: join(app.getAppPath(), 'assets', process.platform === 'win32' ? 'haharness.ico' : 'haharness.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#808080', height: 46 },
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
  let chats: Conversations;
  try {
    chats = new Conversations(join(app.getPath('userData'), 'chats.sqlite'),
      () => runtime ??= createRuntime());
  } catch {
    dialog.showErrorBox('无法打开本地会话', '无法读取或升级 chats.sqlite。请先备份数据库，再检查文件权限、可用空间和数据完整性。');
    window.destroy();
    return;
  }
  function handle(channel: string, run: (...args: unknown[]) => unknown) {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (event.sender !== contents || event.senderFrame !== contents.mainFrame ||
          event.senderFrame.url !== page) throw new Error('无效页面');
      return run(...args);
    });
  }
  handle('chat:choices', (query = '') => {
    if (typeof query !== 'string' || query.length > 128) throw new Error('无效的提及查询');
    return mentionChoices(abilities, query);
  });
  handle('chat:diagnostic', (run) => chats.diagnostic(threadId(run)));
  handle('chat:copy', (value) => {
    if (typeof value !== 'string' || value.length > 2_000_000 || value.includes('\0'))
      throw new Error('无效复制内容');
    return clipboard.writeText(value);
  });
  handle('chat:notebook', () => chats.notebook());
  handle('chat:change', (revision, mutation) => {
    if (typeof revision !== 'string' || !mutation || typeof mutation !== 'object') throw new Error('无效操作');
    return chats.change(revision, mutation as Mutation);
  });
  handle('chat:parse', (name, bytes) => parseLocal(text(name, 160), bytes));
  handle('chat:annotate', (id, source, change) => {
    if (!change || typeof change !== 'object') throw new Error('无效标记');
    return chats.annotate(threadId(id), threadId(source), change as import('./protocol.js').Annotation);
  });
  handle('chat:detach', (id, source, index) => chats.detach(threadId(id), threadId(source), Number(index)));
  handle('chat:list', () => chats.list());
  handle('chat:rename', (id, title, settings) => {
    const options = settings as Record<string, unknown> | undefined;
    if (options === undefined) return chats.rename(threadId(id), text(title, 80));
    if (!options || typeof options.group !== 'string' || options.group.length > 32 ||
      typeof options.pinned !== 'boolean' || typeof options.archived !== 'boolean') throw new Error('无效会话选项');
    chats.rename(threadId(id), text(title, 80), { group: options.group.trim(), pinned: options.pinned, archived: options.archived });
  });
  handle('chat:export', async (value) => {
    const id = threadId(value);
    const result = await dialog.showSaveDialog(window, { title: '导出当前对话', defaultPath: 'Haharness.md',
      filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (result.canceled || !result.filePath) return false;
    if (!/\.md$/i.test(result.filePath)) throw new Error('文件扩展名应为 .md');
    await writeFile(result.filePath, chats.markdown(id), 'utf8');
    return true;
  });
  handle('chat:open', async (value) => {
    const url = publicUrl(value);
    if (!url) throw new Error('外部链接无效');
    const result = await dialog.showMessageBox(window, {
      message: '在默认浏览器中打开 ' + new URL(url).host + '？', detail: url,
      buttons: ['取消', '打开网页'], defaultId: 0, cancelId: 0,
    });
    if (result.response === 1) await shell.openExternal(url);
  });
  handle('chat:remove', (id) => chats.remove(threadId(id)));
  handle('chat:control', (value, run, command) => {
    const id = threadId(value), request = threadId(run);
    if (!command || typeof command !== 'object') throw new Error('无效操作');
    const { type, ticket, text: extra } = command as Record<string, unknown>;
    if (type === 'pause' || type === 'resume') return chats.control(id, request, { type });
    if (type === 'approve' || type === 'reject') return chats.control(id, request, { type, ticket: threadId(ticket) });
    if (type === 'supplement') return chats.control(id, request, { type, text: text(extra, 2000) });
    throw new Error('无效操作');
  });
  handle('chat:stop', (id) => chats.stop(threadId(id)));
  handle('chat:ask', (id, action, request) => {
    const token = threadId(request);
    return chats.ask(threadId(id), parseAction(action), (thread) => {
      if (!contents.isDestroyed()) contents.send('chat:start', thread, token);
    }, (delta) => {
      if (!contents.isDestroyed()) contents.send('chat:delta', id, delta, token);
    });
  });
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
