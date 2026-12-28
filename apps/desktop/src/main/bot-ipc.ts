import { dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import type { DesktopWindow } from './game-dock';
import { benchmarkPresets, botChannels, type BotRequest } from '../bot-api';
import type { MatchHistory } from './match-history';
import type { LocalBotLibrary } from './bot-library';
import type { BridgeLauncher } from './bridge-launcher';
import { readBenchmarkReport } from './benchmark-report';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { readClip, readRecording } from './bot-recording';
import type { AppPaths } from '../../../../scripts/app-paths.mjs';

export function registerBotHandlers(
  library: LocalBotLibrary,
  launcher: BridgeLauncher,
  currentWindow: () => DesktopWindow | null,
  paths: AppPaths,
  history: MatchHistory,
  canRecord: (matchId: string) => boolean,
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
  ipcMain.handle(botChannels.history, (event, legacy: unknown) => {
    if (!authorize(event)) throw new Error('对战记录请求无效。');
    return history.load(legacy);
  });
  ipcMain.handle(botChannels.archive, (event, segment: unknown) => {
    if (!authorize(event)) throw new Error('对战记录请求无效。');
    return history.archive(segment);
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
      if (launcher.switching && ['reload', 'record'].includes(request.type))
        return { ok: false, reason: '正在切换对局模式。' };
      if (request.type === 'reload' && library.state.activeId !== request.id)
        return { ok: false, reason: '只能重新加载正在运行的机器人。' };
      if (request.type === 'prepare') {
        if (!launcher.ready(request.mode)) return { ok: false, reason: '对局状态已变化，请稍后再试。' };
        if (window.isDestroyed() || library.state.selectedId !== request.id || library.state.activeId) {
          return { ok: false, reason: '机器人已切换，请重新确认选择。' };
        }
        return await library.run(request, paths.recordings);
      }
      if (request.type === 'record') {
        await mkdir(paths.recordings, { recursive: true });
        if (launcher.switching || window.isDestroyed() || !canRecord(request.matchId))
          return { ok: false, reason: '当前无法录制，请确认机器人正在本局运行。' };
        return await library.run(request, paths.recordings);
      }
      if (request.type === 'create' || request.type === 'simulate') {
        const project = request.type === 'create';
        const save = await dialog.showSaveDialog(window, {
          title: project ? '选择新项目的位置和名称' : '保存到新的录制文件',
          defaultPath: project
            ? join(paths.bots, 'my-ra3-bot')
            : join(paths.recordings, request.type + '-' + Date.now() + '.jsonl'),
          filters: project ? undefined : [{ name: 'JSONL', extensions: ['jsonl'] }],
        });
        if (save.canceled || !save.filePath || window.isDestroyed()) return { ok: true };
        return request.type === 'create'
          ? await library.create(save.filePath, request.template)
          : await library.run(request, save.filePath);
      }
      if (request.type === 'save-benchmark') {
        if (library.state.busy) return { ok: false, reason: '请先等待当前操作完成。' };
        const answer = await dialog.showOpenDialog(window, {
          title: '选择测试报告的保存位置',
          buttonLabel: '保存报告',
          defaultPath: paths.reports,
          properties: ['openDirectory', 'createDirectory'],
        });
        if (answer.canceled || !answer.filePaths[0] || window.isDestroyed()) return { ok: true };
        return await library.run(request, answer.filePaths[0]);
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
        const report = await readBenchmarkReport(file);
        if (!library.state.busy) await library.discardBenchmark();
        return { ok: true, file, report };
      }
      if (request.type === 'delete-history') {
        const count = request.selected.length;
        const { files, remove } = history.prepareDeletion(request.selected);
        const answer = await dialog.showMessageBox(window, {
          type: 'warning',
          title: '对战记录',
          message: count === 1 ? '删除这条对战记录？' : `删除这 ${count} 条对战记录？`,
          detail: files.length
            ? '删除后无法恢复列表记录。保留的录制仍可通过「打开录制」查看。'
            : '删除后无法恢复列表记录。',
          checkboxLabel: files.length ? `同时将关联的 ${files.length} 段录制移到回收站` : undefined,
          checkboxChecked: false,
          buttons: ['取消', '删除'],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
        });
        if (answer.response !== 1 || window.isDestroyed()) return { ok: true };
        const recycle = async (targets: string[]) => {
          try {
            await library.recorder.trashClips(paths.recordings, targets, path => shell.trashItem(path));
          } catch {
            throw new Error('有录制未能移入回收站，已保留列表记录。请检查文件后重试。');
          }
        };
        return { ok: true, history: await remove(answer.checkboxChecked ? recycle : undefined) };
      }
      if (request.type === 'view-recording') {
        if (request.file !== undefined) {
          return (
            (await readClip(paths.recordings, request.file)) ?? {
              ok: false,
              reason: '找不到这段录制，请用「打开录制」选择文件。',
            }
          );
        }
        // Do not offer a just-closed JSONL that is about to be replaced by its archive.
        await library.recorder.whenIdle();
        if (window.isDestroyed()) return { ok: true };
        const open = await dialog.showOpenDialog(window, {
          title: '打开录制',
          defaultPath: paths.recordings,
          properties: ['openFile'],
          filters: [{ name: '对战录制', extensions: ['jsonl', 'br'] }],
        });
        if (open.canceled || !open.filePaths[0] || window.isDestroyed()) return { ok: true };
        return await readRecording(open.filePaths[0]);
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
        typeof request.autoControl === 'boolean' &&
        (request.autoRecord === undefined || typeof request.autoRecord === 'boolean')
      ) {
        return {
          type: 'prepare',
          id: request.id,
          mode: request.mode,
          autoControl: request.autoControl,
          autoRecord: request.autoRecord === true,
        };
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
    case 'save-benchmark':
      if (typeof request.reportId === 'string' && request.reportId)
        return { type: request.type, reportId: request.reportId };
      return;
    case 'open-benchmark':
    case 'cancel-benchmark':
      return { type: request.type };
    case 'create':
      if (typeof request.template === 'string') return { type: 'create', template: request.template };
      return;
    case 'finish-record':
      if (typeof request.file === 'string') return { type: 'finish-record', file: request.file };
      return;
    case 'stop':
      return { type: 'stop' };
    case 'record':
      if (typeof request.id === 'string' && typeof request.matchId === 'string' && request.matchId)
        return { type: 'record', id: request.id, matchId: request.matchId };
      return;
    case 'view-recording':
      if (request.file === undefined || typeof request.file === 'string')
        return { type: 'view-recording', file: request.file };
      return;
    case 'delete-history':
      if (Array.isArray(request.selected) && request.selected.length > 0 && request.selected.length <= 30)
        return { type: 'delete-history', selected: request.selected };
      return;
    case 'simulate':
    case 'edit':
    case 'versions':
    case 'upgrade':
    case 'select':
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
