import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { botChannels, type BotRequest } from '../bot-api';
import type { LocalBotLibrary } from './bot-library';
import type { BridgeLauncher } from './bridge-launcher';

export function registerBotHandlers(library: LocalBotLibrary, launcher: BridgeLauncher,
  currentWindow: () => BrowserWindow | null) {
  const authorize = (event: IpcMainInvokeEvent) => {
    const window = currentWindow();
    return window && event.sender === window.webContents && event.senderFrame === event.sender.mainFrame ? window : null;
  };
  ipcMain.handle(botChannels.get, event => {
    if (!authorize(event)) throw new Error('Invalid Bot library request');
    return library.state;
  });
  ipcMain.handle(botChannels.request, async (event, value: unknown) => {
    const window = authorize(event);
    const request = parseRequest(value);
    if (!window || !request) return { ok: false, reason: '机器人操作无效。' };
    try {
      if (request.type === 'launcher') return await launcher.start(window, request.mode);
      if (request.type !== 'import') return await library.run(request);
      const project = request.kind === 'project';
      const answer = await dialog.showOpenDialog(window, {
        title: project ? '导入机器人项目' : '选择机器人脚本',
        properties: [project ? 'openDirectory' : 'openFile'],
        filters: project ? undefined : [{ name: 'JavaScript', extensions: ['js', 'cjs', 'mjs'] }],
      });
      return answer.canceled || window.isDestroyed() || !answer.filePaths[0]
        ? { ok: true } : await library.add(request.kind, answer.filePaths[0]);
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  });
}

function parseRequest(value: unknown): BotRequest | undefined {
  if (!value || typeof value !== 'object') return;
  const request = value as Partial<BotRequest>;
  switch (request.type) {
    case 'import':
      if (request.kind === 'project' || request.kind === 'script') return { type: 'import', kind: request.kind };
      return;
    case 'launcher':
      if (request.mode === 'demo' || request.mode === 'native') return { type: 'launcher', mode: request.mode };
      return;
    case 'stop':
      return { type: 'stop' };
    case 'select':
    case 'start':
    case 'install':
    case 'reload':
    case 'remove':
      if (typeof request.id === 'string') return { type: request.type, id: request.id };
      return;
    case 'watch':
      if (typeof request.id === 'string' && typeof request.enabled === 'boolean') {
        return { type: 'watch', id: request.id, enabled: request.enabled };
      }
  }
}
