import { dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { DesktopWindow } from './game-dock';
import { benchmarkPresets, botChannels, type BotRequest } from '../bot-api';
import type { LocalBotLibrary } from './bot-library';
import type { BridgeLauncher } from './bridge-launcher';
import { readBenchmarkReport } from './benchmark-report';
import { join } from 'node:path';
import type { AppPaths } from '../../../../scripts/app-paths.mjs';

export function registerBotHandlers(
  library: LocalBotLibrary,
  launcher: BridgeLauncher,
  currentWindow: () => DesktopWindow | null,
  paths: AppPaths,
) {
  const authorize = (event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>) => {
    const window = currentWindow();
    return window && event.sender === window.webContents && event.senderFrame === event.sender.mainFrame
      ? window
      : null;
  };
  ipcMain.on(botChannels.ready, (event, demo: unknown) => {
    if (authorize(event) && typeof demo === 'boolean') {
      launcher.initialize(demo || !library.state.nativeAvailable ? 'demo' : 'native');
    }
  });
  ipcMain.handle(botChannels.get, event => {
    if (!authorize(event)) throw new Error('Invalid Bot library request');
    return launcher.withLauncher(library.state);
  });
  ipcMain.handle(botChannels.request, async (event, value: unknown) => {
    const window = authorize(event);
    const request = parseRequest(value);
    if (!window || !request) return { ok: false, reason: '机器人操作无效。' };
    try {
      if (request.type === 'switch-mode') {
        if (library.state.busy) return { ok: false, reason: '请先等待当前操作完成。' };
        if (request.mode === 'native' && !library.state.nativeAvailable)
          return { ok: false, reason: '原生模式需要 Windows。' };
        return await launcher.switchMode(request.mode, () => library.run({ type: 'stop' }));
      }
      if (launcher.switching && ['start', 'reload', 'record'].includes(request.type))
        return { ok: false, reason: '正在切换对局模式。' };
      if (request.type === 'prepare') {
        if (!launcher.ready(request.mode)) return { ok: false, reason: '对局状态已变化，请稍后再试。' };
        if (window.isDestroyed() || library.state.selectedId !== request.id || library.state.activeId) {
          return { ok: false, reason: '机器人已切换，请重新确认选择。' };
        }
        return await library.run(request);
      }
      if (request.type === 'create' || request.type === 'record' || request.type === 'simulate') {
        const project = request.type === 'create';
        const save = await dialog.showSaveDialog(window, {
          title: project ? '选择新项目的位置和名称' : '保存到新的录制文件',
          defaultPath: project
            ? join(paths.bots, 'my-ra3-bot')
            : join(paths.recordings, request.type + '-' + Date.now() + '.jsonl'),
          filters: project ? undefined : [{ name: 'JSONL', extensions: ['jsonl'] }],
        });
        if (save.canceled || !save.filePath || window.isDestroyed()) return { ok: true };
        if (request.type === 'record' && launcher.switching) return { ok: false, reason: '正在切换对局模式。' };
        return request.type === 'create'
          ? await library.create(save.filePath, request.template)
          : await library.run(request, save.filePath);
      }
      if (request.type === 'benchmark') {
        if (library.state.busy || library.state.activeId)
          return { ok: false, reason: '请先停止当前 Bot 或等待其他操作。' };
        const answer = await dialog.showOpenDialog(window, {
          title: '选择测试报告的保存位置',
          defaultPath: paths.reports,
          properties: ['openDirectory', 'createDirectory'],
        });
        if (answer.canceled || !answer.filePaths[0] || window.isDestroyed()) return { ok: true };
        return await library.run(request, join(answer.filePaths[0], 'ra3-' + request.preset + '-' + Date.now()));
      }
      if (request.type === 'open-benchmark') {
        const answer = await dialog.showOpenDialog(window, {
          title: '打开批量测试报告',
          defaultPath: paths.reports,
          properties: ['openFile'],
          filters: [{ name: 'JSON', extensions: ['json'] }],
        });
        const file = answer.filePaths[0];
        if (answer.canceled || !file || window.isDestroyed()) return { ok: true };
        return { ok: true, file, report: await readBenchmarkReport(file) };
      }
      if (request.type === 'replay') {
        const open = await dialog.showOpenDialog(window, {
          title: '打开录制',
          defaultPath: paths.recordings,
          properties: ['openFile'],
          filters: [{ name: 'JSONL', extensions: ['jsonl'] }],
        });
        if (open.canceled || !open.filePaths[0] || window.isDestroyed()) return { ok: true };
        return await library.run(request, open.filePaths[0]);
      }
      if (request.type !== 'import') return await library.run(request);
      const project = request.kind === 'project';
      const answer = await dialog.showOpenDialog(window, {
        title: project ? '导入机器人项目' : '选择机器人脚本',
        defaultPath: paths.bots,
        properties: [project ? 'openDirectory' : 'openFile'],
        filters: project ? undefined : [{ name: 'JavaScript', extensions: ['js', 'cjs', 'mjs'] }],
      });
      return answer.canceled || window.isDestroyed() || !answer.filePaths[0]
        ? { ok: true }
        : await library.add(request.kind, answer.filePaths[0]);
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  });
}

function parseRequest(value: unknown): BotRequest | undefined {
  if (!value || typeof value !== 'object') return;
  const request = value as Partial<BotRequest>;
  switch (request.type) {
    case 'prepare':
      if (
        typeof request.id === 'string' &&
        (request.mode === 'demo' || request.mode === 'native') &&
        typeof request.autoControl === 'boolean'
      ) {
        return { type: 'prepare', id: request.id, mode: request.mode, autoControl: request.autoControl };
      }
      return;
    case 'import':
      if (request.kind === 'project' || request.kind === 'script') return { type: 'import', kind: request.kind };
      return;
    case 'switch-mode':
      if (request.mode === 'demo' || request.mode === 'native') return { type: 'switch-mode', mode: request.mode };
      return;
    case 'benchmark':
      if (
        typeof request.id === 'string' &&
        request.preset &&
        benchmarkPresets.includes(request.preset) &&
        (request.baseline === undefined || typeof request.baseline === 'string')
      ) {
        return { type: request.type, id: request.id, preset: request.preset, baseline: request.baseline };
      }
      return;
    case 'label-version':
      if (typeof request.id === 'string' && typeof request.label === 'string' && request.label.length <= 60) {
        return { type: request.type, id: request.id, label: request.label };
      }
      return;
    case 'open-benchmark':
    case 'cancel-benchmark':
      return { type: request.type };
    case 'create':
      if (typeof request.template === 'string') return { type: 'create', template: request.template };
      return;
    case 'finish-record':
      return { type: 'finish-record' };
    case 'stop':
      return { type: 'stop' };
    case 'record':
    case 'replay':
    case 'simulate':
    case 'edit':
    case 'versions':
    case 'upgrade':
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
