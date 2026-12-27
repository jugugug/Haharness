import { chatSources } from './sources.js';
import { disposeLocalParser, parseLocal } from './parse-local.js';
import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell, type IpcMainInvokeEvent } from 'electron';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DeepSeekAccountManager } from './account.js';
import { runHostAsr, runHostImageSearch, runHostOcr, runHostTts } from './media-services.js';
import type { Action, Annotation, Mutation } from './protocol.js';
import { publicUrl } from './protocol.js';
import { Conversations } from './conversations.js';
import { maxQuestionLength, requireText, requireUuid, validateEffortField, validateMaterials, validateMentionsField, validateModelField } from './validate.js';

app.setName('Haharness');
if (process.platform === 'win32') app.setAppUserModelId('Haharness.Chat');
const page = pathToFileURL(join(app.getAppPath(), 'ui', 'index.html')).href;

const text = requireText;
const threadId = requireUuid;

function parseAction(value: unknown): Action {
  if (!value || typeof value !== 'object') throw new Error('无效操作');
  const { type, target, question } = value as Record<string, unknown>;
  switch (type) {
    case 'send': {
      const materials = validateMaterials('materials' in value ? value.materials : [], { strictImage: true, strictMessageId: true });
      const mentions = validateMentionsField('mentions' in value ? value.mentions : undefined);
      const model = validateModelField('model' in value ? value.model : undefined);
      const thinkingEffort = validateEffortField('thinkingEffort' in value ? value.thinkingEffort : undefined);
      return {
        type,
        ...(mentions && { mentions }),
        ...(model && { model }),
        ...(thinkingEffort !== undefined && { thinkingEffort }),
        ...('skipFiles' in value && value.skipFiles === true && { skipFiles: true }),
        ...('assistVision' in value && value.assistVision === true && { assistVision: true }),
        question: text(question, maxQuestionLength),
        materials,
        web: 'web' in value && value.web === true,
        thinking: thinkingEffort !== undefined ? thinkingEffort !== 'off' : ('thinking' in value && value.thinking === true),
      };
    }
    case 'edit': return { type, target: threadId(target), question: text(question, maxQuestionLength) };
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
  let micArmed = false;
  contents.session.setPermissionRequestHandler((webContents, permission, respond, details) => {
    const mediaTypes = 'mediaTypes' in details && Array.isArray(details.mediaTypes) ? details.mediaTypes : undefined;
    const audioOnly = !mediaTypes || (mediaTypes.length > 0 && mediaTypes.every((t) => t === 'audio'));
    respond(webContents === contents && permission === 'media' && micArmed && audioOnly);
  });

  let chats: Conversations;
  const mediaOps = new Map<string, AbortController>();
  const account = new DeepSeekAccountManager({
    filePath: join(app.getPath('userData'), 'deepseek-account.json'),
    cipher: {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (blob) => safeStorage.decryptString(blob),
    },
    sources: chatSources,
    activeTasks: () => (chats?.activeCount() ?? 0) + mediaOps.size,
    stopActiveTasks: () => {
      chats?.stopAll();
      for (const controller of mediaOps.values()) controller.abort();
      mediaOps.clear();
    },
  });
  try {
    chats = new Conversations(join(app.getPath('userData'), 'chats.sqlite'),
      () => account.runtime(), 'search', {
        checkModel: (id, effort, thinking) => account.checkModel(id, effort, thinking),
        supportsImage: (id) => account.supportsImage(id),
      });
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
  function requireApiKeyInput(value: unknown): string {
    if (typeof value !== 'string' || !value.trim() || value.length > 512 || value.includes('\0')) {
      throw new Error('无效的 API Key 参数');
    }
    return value;
  }
  handle('chat:accountStatus', () => account.status());
  handle('chat:accountVerify', (apiKey) => account.verify(requireApiKeyInput(apiKey)));
  handle('chat:accountSave', (apiKey) => account.save(requireApiKeyInput(apiKey)));
  handle('chat:accountRefresh', () => account.refresh());
  handle('chat:accountDelete', (options) => {
    if (options !== undefined && (typeof options !== 'object' || options === null)) throw new Error('无效删除参数');
    const stopActive = options && 'stopActive' in options && (options as { stopActive?: unknown }).stopActive === true;
    return account.remove(stopActive ? { stopActive: true } : undefined);
  });
  handle('chat:imageSearch', async (opId, raw) => {
    const id = threadId(opId, '无效操作标识');
    if (!raw || typeof raw !== 'object') throw new Error('无效以图搜图参数');
    const rec = raw as Record<string, unknown>;
    const controller = new AbortController();
    const delEpoch = account.credentialDeletionEpoch();
    mediaOps.set(id, controller);
    try {
      const res = await runHostImageSearch(account.runtime().core, {
        confirmed: rec.confirmed === true,
        imageDataUrl: typeof rec.imageDataUrl === 'string' ? rec.imageDataUrl : '',
        ...(typeof rec.query === 'string' && rec.query.trim() && { query: rec.query.trim().slice(0, 500) }),
        ...(typeof rec.count === 'number' && Number.isSafeInteger(rec.count) && { count: rec.count }),
      }, { signal: controller.signal, isRevoked: () => account.credentialDeletionEpoch() !== delEpoch });
      return { results: [...res.results] };
    } finally {
      if (mediaOps.get(id) === controller) mediaOps.delete(id);
    }
  });
  handle('chat:ocr', async (opId, raw) => {
    const id = threadId(opId, '无效操作标识');
    if (!raw || typeof raw !== 'object') throw new Error('无效 OCR 参数');
    const rec = raw as Record<string, unknown>;
    const pages = Array.isArray(rec.pages)
      ? rec.pages.slice(0, 8).map((p) => {
          const item = p && typeof p === 'object' ? (p as Record<string, unknown>) : {};
          return {
            location: typeof item.location === 'string' ? item.location.slice(0, 120) : '页面',
            ...(typeof item.imageUrl === 'string' && { imageUrl: item.imageUrl }),
          };
        })
      : [];
    const controller = new AbortController();
    const delEpoch = account.credentialDeletionEpoch();
    mediaOps.set(id, controller);
    try {
      const res = await runHostOcr(account.runtime().core, {
        confirmed: rec.confirmed === true,
        title: typeof rec.title === 'string' ? rec.title.slice(0, 160) : '图片',
        ...(rec.purpose === 'rich_layout_recognition'
          ? { purpose: 'rich_layout_recognition' as const }
          : { purpose: 'text_recognition' as const }),
        pages,
      }, { signal: controller.signal, isRevoked: () => account.credentialDeletionEpoch() !== delEpoch });
      return {
        purpose: res.purpose,
        pages: res.pages.map((p) => ({ ...p })),
        complete: res.complete,
        okCount: res.okCount,
        incompleteCount: res.incompleteCount,
        ...(res.inputTokens !== undefined && { inputTokens: res.inputTokens }),
        ...(res.outputTokens !== undefined && { outputTokens: res.outputTokens }),
      };
    } finally {
      if (mediaOps.get(id) === controller) mediaOps.delete(id);
    }
  });
  handle('chat:cancelMedia', (opId) => {
    const id = threadId(opId, '无效操作标识');
    mediaOps.get(id)?.abort();
    mediaOps.delete(id);
  });
  handle('chat:micArm', (armed) => {
    if (typeof armed !== 'boolean') throw new Error('无效录音状态参数');
    micArmed = armed;
  });
  handle('chat:asr', async (opId, raw) => {
    const id = threadId(opId, '无效操作标识');
    if (!raw || typeof raw !== 'object') throw new Error('无效语音识别参数');
    const rec = raw as Record<string, unknown>;
    const rawBytes = rec.bytes;
    let bytes: Uint8Array;
    if (rawBytes instanceof ArrayBuffer) {
      bytes = new Uint8Array(rawBytes);
    } else if (ArrayBuffer.isView(rawBytes)) {
      bytes = new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
    } else {
      throw new Error('无效音频数据');
    }
    if (!bytes.byteLength || bytes.byteLength > 8 * 1024 * 1024) {
      throw new Error('音频为空或超过 8 MiB 限制');
    }
    const controller = new AbortController();
    const delEpoch = account.credentialDeletionEpoch();
    mediaOps.set(id, controller);
    try {
      const res = await runHostAsr(account.runtime().core, {
        confirmed: rec.confirmed === true,
        fileName: typeof rec.fileName === 'string' ? rec.fileName.slice(0, 160) : 'recording.wav',
        mimeType: typeof rec.mimeType === 'string' ? rec.mimeType.slice(0, 80) : 'audio/wav',
        bytes,
      }, { signal: controller.signal, isRevoked: () => account.credentialDeletionEpoch() !== delEpoch });
      return {
        text: res.text,
        ...(res.durationMs !== undefined && { durationMs: res.durationMs }),
        ...(res.requestId && { requestId: res.requestId }),
      };
    } finally {
      if (mediaOps.get(id) === controller) mediaOps.delete(id);
    }
  });
  handle('chat:tts', async (opId, raw) => {
    const id = threadId(opId, '无效操作标识');
    if (!raw || typeof raw !== 'object') throw new Error('无效语音合成参数');
    const rec = raw as Record<string, unknown>;
    const controller = new AbortController();
    const delEpoch = account.credentialDeletionEpoch();
    mediaOps.set(id, controller);
    try {
      const res = await runHostTts(account.runtime().core, {
        confirmed: rec.confirmed === true,
        text: typeof rec.text === 'string' ? rec.text : '',
        voiceId: rec.voiceId === 'tide' ? 'tide' : 'stella',
        format: rec.format === 'pcm' ? 'pcm' : 'wav',
        filterMarkdown: rec.filterMarkdown !== false,
      }, { signal: controller.signal, isRevoked: () => account.credentialDeletionEpoch() !== delEpoch });
      return {
        audio: res.audio,
        format: res.format,
        mimeType: res.mimeType,
      };
    } finally {
      if (mediaOps.get(id) === controller) mediaOps.delete(id);
    }
  });
  handle('chat:choices', (query = '') => {
    if (typeof query !== 'string' || query.length > 128) throw new Error('无效的提及查询');
    return chats.choices(query);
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
    const c = change as Record<string, unknown>;
    if (c.type === 'reuse' && c.revision !== undefined) {
      return chats.annotate(threadId(id), threadId(source), {
        type: 'reuse', index: Number(c.index), enabled: Boolean(c.enabled), revision: threadId(c.revision),
      });
    }
    if (c.type === 'clearRollback') {
      return chats.annotate(threadId(id), threadId(source), {
        type: 'clearRollback',
        ...(c.revision !== undefined && { revision: text(c.revision, 128) }),
      });
    }
    return chats.annotate(threadId(id), threadId(source), change as Annotation);
  });
  handle('chat:detach', (id, source, index, revision) =>
    chats.detach(threadId(id), threadId(source), Number(index), revision !== undefined ? threadId(revision) : undefined));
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
    const rec = command as Record<string, unknown>;
    const { type, ticket, text: extra } = rec;
    if (type === 'pause' || type === 'resume') return chats.control(id, request, { type });
    if (type === 'approve' || type === 'reject') return chats.control(id, request, { type, ticket: threadId(ticket) });
    if (type === 'supplement') {
      const materials = validateMaterials('materials' in rec ? rec.materials : [], { strictImage: true, strictMessageId: true });
      const mentions = validateMentionsField('mentions' in rec ? rec.mentions : undefined);
      return chats.control(id, request, {
        type,
        text: text(extra, maxQuestionLength),
        ...(materials.length && { materials }),
        ...(mentions && { mentions }),
        ...(rec.web === true && { web: true }),
        ...(typeof rec.skipFiles === 'boolean' && { skipFiles: rec.skipFiles }),
        ...(rec.assistVision === true && { assistVision: true }),
      });
    }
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
  window.once('closed', () => {
    micArmed = false;
    for (const controller of mediaOps.values()) controller.abort();
    mediaOps.clear();
    void disposeLocalParser();
    chats.close();
  });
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
