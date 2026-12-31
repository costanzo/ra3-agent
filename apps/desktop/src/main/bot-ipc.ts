import { tr } from '../i18n';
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
  ipcMain.handle(botChannels.history, event => {
    if (!authorize(event)) throw new Error(tr('native.invalidMatchHistoryRequest'));
    return history.load();
  });
  ipcMain.handle(botChannels.archive, (event, segment: unknown) => {
    if (!authorize(event)) throw new Error(tr('native.invalidMatchHistoryRequest'));
    return history.archive(segment);
  });
  ipcMain.handle(botChannels.request, async (event, value: unknown) => {
    const window = authorize(event);
    const request = parseRequest(value);
    if (!window || !request) return { ok: false, reason: tr('native.invalidBotOperation') };
    try {
      if (request.type === 'switch-mode') {
        if (library.state.busy) return { ok: false, reason: tr('native.waitForTheCurrentOperationToLabel') };
        if (request.mode === 'native' && !library.state.nativeAvailable)
          return { ok: false, reason: tr('native.livePlayRequiresWindows') };
        return await launcher.switchMode(request.mode, () => library.run({ type: 'stop' }));
      }
      if (launcher.switching && ['reload', 'record'].includes(request.type))
        return { ok: false, reason: tr('native.switchingMatchModes') };
      if (request.type === 'reload' && library.state.activeId !== request.id)
        return { ok: false, reason: tr('native.onlyARunningBotCanBe') };
      if (request.type === 'prepare') {
        if (!launcher.ready(request.mode)) return { ok: false, reason: tr('native.theMatchChangedTryAgain') };
        if (window.isDestroyed() || library.state.selectedId !== request.id || library.state.activeId) {
          return { ok: false, reason: tr('native.theBotChangedCheckYourSelection') };
        }
        return await library.run(request, paths.recordings);
      }
      if (request.type === 'record') {
        await mkdir(paths.recordings, { recursive: true });
        if (launcher.switching || window.isDestroyed() || !canRecord(request.matchId))
          return { ok: false, reason: tr('native.startTheBotInThisMatch') };
        return await library.run(request, paths.recordings);
      }
      if (request.type === 'create' || request.type === 'simulate') {
        const project = request.type === 'create';
        const save = await dialog.showSaveDialog(window, {
          title: project ? tr('native.chooseAProjectNameAndLocation') : tr('native.saveToANewRecording'),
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
        if (library.state.busy) return { ok: false, reason: tr('native.waitForTheCurrentOperationToLabel') };
        const answer = await dialog.showOpenDialog(window, {
          title: tr('native.chooseAReportFolder'),
          buttonLabel: tr('common.saveReport'),
          defaultPath: paths.reports,
          properties: ['openDirectory', 'createDirectory'],
        });
        if (answer.canceled || !answer.filePaths[0] || window.isDestroyed()) return { ok: true };
        return await library.run(request, answer.filePaths[0]);
      }
      if (request.type === 'open-benchmark') {
        const answer = await dialog.showOpenDialog(window, {
          title: tr('native.openBenchmarkReport'),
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
          title: tr('common.matchHistory'),
          message: count === 1 ? tr('native.deleteThisMatchRecord') : tr('native.deleteMatches', { count }),
          detail: files.length ? tr('native.thisCannotBeUndoneYouCan') : tr('native.thisCannotBeUndone'),
          checkboxLabel: files.length ? tr('native.recycleClips', { count: files.length }) : undefined,
          checkboxChecked: false,
          buttons: [tr('common.cancel'), tr('native.delete')],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
        });
        if (answer.response !== 1 || window.isDestroyed()) return { ok: true };
        const recycle = async (targets: string[]) => {
          try {
            await library.recorder.trashClips(paths.recordings, targets, path => shell.trashItem(path));
          } catch {
            throw new Error(tr('native.someRecordingsCouldNotBeMoved'));
          }
        };
        return { ok: true, history: await remove(answer.checkboxChecked ? recycle : undefined) };
      }
      if (request.type === 'view-recording') {
        if (request.file !== undefined) {
          return (
            (await readClip(paths.recordings, request.file)) ?? {
              ok: false,
              reason: tr('native.recordingNotFoundUseOpenRecording'),
            }
          );
        }
        // Do not offer a just-closed JSONL that is about to be replaced by its archive.
        await library.recorder.whenIdle();
        if (window.isDestroyed()) return { ok: true };
        const open = await dialog.showOpenDialog(window, {
          title: tr('common.openRecording'),
          defaultPath: paths.recordings,
          properties: ['openFile'],
          filters: [{ name: tr('native.matchRecordings'), extensions: ['jsonl', 'br'] }],
        });
        if (open.canceled || !open.filePaths[0] || window.isDestroyed()) return { ok: true };
        return await readRecording(open.filePaths[0]);
      }
      if (request.type !== 'import') return await library.run(request);
      const project = request.kind === 'project';
      const answer = await dialog.showOpenDialog(window, {
        title: project ? tr('native.importBotProject') : tr('native.chooseABotScript'),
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
