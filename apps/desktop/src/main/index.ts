import { languageChannels, resolveLanguage } from '../i18n/languages';
import { LanguageSettings } from './language';
import { i18n, tr } from '../i18n';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { botChannels } from '../bot-api';
import { LocalBotLibrary } from './bot-library';
import { registerBotHandlers } from './bot-ipc';
import { BridgeLauncher } from './bridge-launcher';
import { GameDock, type DesktopWindow } from './game-dock';
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell } from 'electron';
import { advisorChannels, type AdvisorRequest } from '../advisor-api';
import { AdvisorHost } from './advisor-host';
import { AdvisorProfiles } from './advisor-profiles';
import { desktopHome } from './app-home';
import { DesktopUpdates } from './desktop-updates';
import { claimDesktop, focusDesktop } from './single-instance';
import { MatchHistory } from './match-history';
import { MatchDiagnostics } from './match-diagnostics';
import { agentChannels } from '../agent-api';
import { commandHistoryChannels, commandStates, type CommandHistoryQuery } from '../command-history';
import {
  canTakeControl,
  feedChannels,
  joinedMatchId,
  type CameraFocus,
  type BuildingOrder,
  type PlayerOrder,
  type Order,
  type OrderResult,
  type SoundFailure,
  type SoundSettings,
  type UnitOrder,
} from '../feed';
import { LiveSession } from '@runtime/live-session';
import { routeActors } from '../../../../framework/sdk/src/unit-actions';
import { parseUnitOrder, unitOrderFailure } from './unit-order';
import { scriptBotFactory } from '@runtime/bot/manager';
import type { Intent } from '@runtime/core/contracts';
import { CommandJournal, manualCommandResult } from './command-journal';
import { agentEntry, manualEntry } from './command-labels';
import { MatchRoster } from './match-roster';
import { unitRosterChannels } from '../unit-roster';

if (process.platform === 'win32') app.setAppUserModelId('com.costanzo.ra3-agent');
const iconPath = join(__dirname, process.platform === 'win32' ? '../icon.ico' : '../icon.png');

let window: DesktopWindow | null = null;
let quitting = false;
let dock: GameDock | undefined;
let diagnostics: MatchDiagnostics | undefined;
let history: MatchHistory | undefined;
let advisor: AdvisorHost | undefined;
let joinedMatch: string | null = null;
let handledControlMatch: string | null = null;
const nativeAvailable = process.platform === 'win32';
const updates = new DesktopUpdates(
  batch => {
    if (window && !window.isDestroyed()) window.webContents.send(feedChannels.changed, batch);
  },
  status => {
    if (window && !window.isDestroyed()) window.webContents.send(agentChannels.changed, status);
  },
  () => !window || window.isDestroyed() || window.isMinimized(),
);
const journal = new CommandJournal(change => {
  if (change.type === 'entry') diagnostics?.command(change.entry);
  if (window && !window.isDestroyed()) window.webContents.send(commandHistoryChannels.changed, change);
});
const roster = new MatchRoster(view => {
  if (window && !window.isDestroyed()) window.webContents.send(unitRosterChannels.changed, view);
});
const unitLabel = (matchId: string, unitId: string) => roster.labelForUnit(matchId, unitId);
const agentEntries = new WeakMap<Intent, number>();
const live = new LiveSession({
  offline: () => !!bots?.offline,
  beforeFrame(feed, frame, pollMs) {
    launcher.observe(feed);
    diagnostics?.observe(feed, pollMs, launcher.switching);
    roster.receive(feed, frame.world !== null, nativeAvailable);
    if (feed.connection === 'connected')
      journal.setMatch(feed.status.gamePhase === 'in_match' ? feed.status.matchId : null);
  },
  afterFrame(feed, frame) {
    dock?.receive(feed);
    const library = bots?.state;
    joinedMatch = joinedMatchId(feed, !!library?.activeId, joinedMatch);
    if (library?.recording && library.recording.matchId !== joinedMatch) bots?.recorder.interrupt();
    if (
      frame.world &&
      frame.matchId !== handledControlMatch &&
      library?.autoControl &&
      launcher.ready(library.autoControl) &&
      window &&
      !window.isDestroyed()
    ) {
      const status = agent.status;
      if (status.mode === 'observe' && canTakeControl(feed, status)) {
        // Consume the attempt before requesting the lease, even if the user declines a takeover.
        handledControlMatch = frame.matchId;
        void enableControl(frame.matchId).catch(console.error);
      }
    }
    advisor?.receive(joinedMatch || !frame.world ? frame : { world: null, reason: 'not_in_match', matchId: null });
    syncAgentSquad();
    updates.receive(feed);
  },
  onStatus(status) {
    diagnostics?.agent(status);
    if (status.bot?.error) bots?.recorder.close();
    syncAgentSquad();
    updates.status(status);
  },
  onCommand(intent, update) {
    if (update.state === 'sending') {
      const id = journal.add(agentEntry(intent, currentSnapshot(), unitLabel), update);
      if (id !== undefined) agentEntries.set(intent, id);
    } else {
      journal.update(agentEntries.get(intent), update);
    }
  },
  async confirmTakeover() {
    const current = window;
    if (!current || current.isDestroyed()) return false;
    const answer = await dialog.showMessageBox(current, {
      type: 'question',
      message: tr('native.anotherApplicationControlsThisMatch'),
      detail: tr('native.takingControlWillStopTheOther'),
      buttons: [tr('common.cancel'), tr('native.takeControl')],
      defaultId: 0,
      cancelId: 0,
    });
    return answer.response === 1 && window === current && !current.isDestroyed();
  },
  onControlError(reason) {
    if (!window || window.isDestroyed()) return;
    void dialog.showMessageBox(window, {
      type: 'warning',
      message: reason === 'control_lost' ? tr('native.controlOfThisMatchWasLost') : tr('native.couldNotTakeControl'),
      detail: tr('native.checkThatTheGameIsConnected'),
    });
  },
});
const { agent, client } = live;

function activeFrame() {
  return live.frame();
}

function enableControl(matchId: string | null) {
  return live.enable(matchId, () => agent.setMode('control', matchId));
}

const launcher = new BridgeLauncher(() => client.feed, app.getAppPath(), publishLibrary);
let bots: LocalBotLibrary | undefined;

function publishLibrary() {
  if (bots && window && !window.isDestroyed())
    window.webContents.send(botChannels.change, launcher.withLauncher(bots.state));
}

function syncAgentSquad(): void {
  const membership = agent.squadMembership;
  if (membership) roster.syncSquads(membership.matchId, membership.squads);
}

function takeOverUnit(matchId: string, unitId: string): void {
  agent.takeOver(matchId, unitId);
  syncAgentSquad();
}

function currentSnapshot() {
  return client.feed.connection === 'connected' ? client.feed.snapshot : null;
}

async function recordManual(
  order: Order,
  run: () => Promise<OrderResult>,
  takeOver?: () => void,
  preflight?: () => OrderResult | undefined,
): Promise<OrderResult> {
  const busy = { ok: false, reason: 'input_busy' } as const;
  if (bots?.offline) return busy;
  const id = journal.add(manualEntry(order, currentSnapshot(), unitLabel), { state: 'queued' });
  let started = false;
  try {
    const result = await live.manual<OrderResult>(
      order.matchId,
      () => {
        const blocked = preflight?.();
        if (blocked) return Promise.resolve(blocked);
        takeOver?.();
        started = true;
        journal.update(id, { state: 'sending' });
        return run();
      },
      busy,
    );
    const update = manualCommandResult(result, started);
    if (update.reason === 'snapshot_unavailable' && currentSnapshot()?.freshness === 'stale')
      update.reason = 'snapshot_stale';
    journal.update(id, update);
    return result;
  } catch (error) {
    journal.update(id, manualCommandResult({ ok: false, reason: 'request_failed' }, started));
    throw error;
  }
}

function createWindow(): void {
  const options = {
    title: 'RA3 Agent',
    icon: iconPath,
    width: 1060,
    height: 760,
    minWidth: 660,
    minHeight: 530,
    backgroundColor: '#111410',
  };
  const webPreferences = {
    preload: join(__dirname, '../preload.cjs'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  };
  const restore = () => updates.flush();
  function activateWindow(next: DesktopWindow) {
    if (window && !window.isDestroyed()) window.removeListener('restore', restore);
    window = next;
    window.on('restore', restore);
  }
  if (nativeAvailable) dock = new GameDock(options, webPreferences, () => launcher.executable(), activateWindow);
  const current = dock?.normal ?? new BrowserWindow({ ...options, webPreferences });
  if (!dock) activateWindow(current);
  current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  current.webContents.on('will-navigate', event => event.preventDefault());
  current.on('closed', () => {
    // The BrowserWindow is already destroyed. The dock can still own the active shell.
    if (window === current || dock?.normal === current) {
      dock = undefined;
      window = null;
      advisor?.close();
      live.pause();
    }
  });
  void current.webContents.loadFile(join(__dirname, '../renderer/index.html'));
}

async function initialize(home: string) {
  if (process.platform === 'win32') Menu.setApplicationMenu(null);
  app.dock?.setIcon(iconPath);
  const systemLanguages = () => app.getPreferredSystemLanguages();
  await i18n.changeLanguage(resolveLanguage('system', systemLanguages()).locale);
  let paths;
  let language: LanguageSettings;
  try {
    paths = await desktopHome(home);
    language = new LanguageSettings(paths.settings, systemLanguages);
    await i18n.changeLanguage((await language.load()).locale);
  } catch (error) {
    dialog.showErrorBox(
      tr('native.cannotInitializeTheRa3AgentUser'),
      error instanceof Error ? error.message : String(error),
    );
    app.quit();
    return;
  }
  process.env.RA3_AGENT_HOME = paths.root;
  function checkLanguageSender(event: Electron.IpcMainInvokeEvent) {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame)
      throw Error('Invalid language request');
  }
  ipcMain.handle(languageChannels.read, event => {
    checkLanguageSender(event);
    return language.state;
  });
  ipcMain.handle(languageChannels.save, async (event, value: unknown) => {
    checkLanguageSender(event);
    const state = await language.save(value);
    await i18n.changeLanguage(state.locale);
    advisor?.setLanguage(state.locale);
    return state;
  });
  history = new MatchHistory(paths.matches);
  const incidentDirectory = paths.diagnostics;
  diagnostics = new MatchDiagnostics(incidentDirectory, app.getVersion());
  ipcMain.handle(botChannels.diagnostics, async (event, action: unknown) => {
    const current = window;
    if (
      !current ||
      event.sender !== current.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !diagnostics
    ) {
      return { ok: false, reason: tr('native.invalidDiagnosticsRequest') };
    }
    try {
      if (action === 'open') {
        await mkdir(incidentDirectory, { recursive: true });
        const reason = await shell.openPath(incidentDirectory);
        return reason ? { ok: false, reason } : { ok: true };
      }
      if (action !== 'export') return { ok: false, reason: tr('native.invalidDiagnosticsRequest') };
      const file = await dialog.showSaveDialog(current, {
        title: tr('common.exportDiagnostics'),
        defaultPath: join(paths.diagnostics, 'ra3-diagnostics-' + Date.now() + '.json'),
        filters: [{ name: 'JSON', extensions: ['json'] }],
        properties: ['showOverwriteConfirmation'],
      });
      if (file.canceled || !file.filePath || current.isDestroyed()) return { ok: true };
      await diagnostics.export(file.filePath);
      return { ok: true, file: file.filePath };
    } catch (error) {
      return {
        ok: false,
        reason:
          (error as NodeJS.ErrnoException).code === 'EEXIST'
            ? tr('native.fileAlreadyExistsChooseADifferent')
            : String(error),
      };
    }
  });
  bots = new LocalBotLibrary(
    paths.robots,
    __dirname,
    bot => {
      live.pause();
      handledControlMatch = null;
      agent.selectBot(
        bot
          ? scriptBotFactory(
              bot.entry,
              bots?.recorder.writer(id => joinedMatchId(client.feed, true, null) === id),
              {
                ...bot,
                onCleanup: live.trackCleanup,
              },
            )
          : undefined,
        activeFrame(),
        bot?.name,
      );
      if (bot) client.enableBackgroundSoundWhenReady();
      else client.cancelPendingSoundEnable();
    },
    () => live.pause(),
    publishLibrary,
  );
  try {
    await bots.load(app.commandLine.getSwitchValue('bot') ? resolve(app.commandLine.getSwitchValue('bot')) : undefined);
  } catch (error) {
    dialog.showErrorBox(tr('native.cannotLoadBots'), error instanceof Error ? error.message : String(error));
  }
  registerBotHandlers(
    bots,
    launcher,
    () => window,
    paths,
    history,
    matchId => {
      const status = agent.status;
      return (
        joinedMatch === matchId &&
        status.matchId === matchId &&
        status.canObserve &&
        status.mode !== 'paused' &&
        !!status.bot &&
        !status.bot.error &&
        !!activeFrame().world
      );
    },
  );
  advisor = new AdvisorHost(
    new AdvisorProfiles(paths.advisor, {
      isEncryptionAvailable: () =>
        safeStorage.isEncryptionAvailable() &&
        (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
      encryptString: value => safeStorage.encryptString(value),
      decryptString: value => safeStorage.decryptString(value),
    }),
    state => {
      if (window && !window.isDestroyed()) window.webContents.send(advisorChannels.changed, state);
    },
  );
  advisor.setLanguage(language.state.locale);
  await advisor.load();
  ipcMain.handle(advisorChannels.get, event => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) return;
    return advisor?.state;
  });
  ipcMain.handle(advisorChannels.request, async (event, request: AdvisorRequest) => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) return;
    if (request?.type === 'export' && advisor && window) {
      const report = advisor.report(request.matchId);
      if (!report) return { ok: false, reason: tr('native.noAnalysisForThisMatchYet') };
      try {
        const file = await dialog.showSaveDialog(window, {
          title: tr('native.exportAdvisorAnalysis'),
          defaultPath: join(paths.reports, 'battle-' + Date.now() + '.json'),
          filters: [{ name: 'JSON', extensions: ['json'] }],
        });
        if (!file.canceled && file.filePath) await writeFile(file.filePath, report, { flag: 'wx' });
        return { ok: true, state: advisor.state };
      } catch {
        return { ok: false, reason: tr('native.saveTheAnalysisUnderANew') };
      }
    }
    return advisor?.request(request);
  });
  ipcMain.on(feedChannels.dock, (event, action: unknown) => {
    if (event.sender === window?.webContents && event.senderFrame === event.sender.mainFrame)
      dock?.action(action, client.feed);
  });
  ipcMain.handle(feedChannels.get, () => client.feed);
  ipcMain.on(feedChannels.sync, event => {
    if (event.sender === window?.webContents && event.senderFrame === event.sender.mainFrame) updates.sync();
  });
  ipcMain.handle(feedChannels.map, (event, matchId: unknown) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof matchId !== 'string'
    ) {
      return null;
    }
    return client.getMatchMap(matchId);
  });
  ipcMain.handle(feedChannels.camera, (event, request?: CameraFocus) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof request?.matchId !== 'string' ||
      !Number.isFinite(request.target?.x) ||
      !Number.isFinite(request.target?.y)
    ) {
      return 'invalid_request';
    }
    return client.focusCamera(request);
  });
  ipcMain.handle(unitRosterChannels.get, event => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Invalid unit roster request');
    }
    return roster.view;
  });
  ipcMain.handle(commandHistoryChannels.get, (event, query?: CommandHistoryQuery) => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Invalid command history request');
    }
    const safeQuery: CommandHistoryQuery = {};
    if (typeof query?.matchId === 'string') safeQuery.matchId = query.matchId;
    if (typeof query?.beforeId === 'number' && Number.isSafeInteger(query.beforeId) && query.beforeId > 0) {
      safeQuery.beforeId = query.beforeId;
    }
    if (query?.source === 'manual' || query?.source === 'agent') safeQuery.source = query.source;
    if (query?.state && commandStates.includes(query.state)) safeQuery.state = query.state;
    return journal.read(safeQuery);
  });
  ipcMain.handle(agentChannels.get, () => agent.status);
  ipcMain.handle(agentChannels.mode, (event, mode: unknown, matchId: unknown) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      (mode !== 'paused' && mode !== 'observe' && mode !== 'control') ||
      (matchId !== null && typeof matchId !== 'string')
    )
      return agent.status;
    if (bots?.offline) return agent.status;
    // A manual choice also wins while the bot is still computing its first decision.
    const currentMatch = agent.status.matchId;
    if (currentMatch && (mode === 'paused' || matchId === currentMatch)) handledControlMatch = currentMatch;
    if (mode === 'paused') return live.pause();
    if (launcher.switching || !bots?.state.activeId) return agent.status;
    agent.receive(activeFrame());
    if (mode === 'control') {
      if (!agent.status.canControl || agent.status.bot?.sequence === undefined) return agent.status;
      return enableControl(matchId);
    }
    return live.observe(matchId);
  });
  ipcMain.handle(feedChannels.sound, (event, settings?: SoundSettings): Promise<SoundFailure | null> | SoundFailure => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof settings?.sessionId !== 'string' ||
      typeof settings.backgroundEnabled !== 'boolean'
    ) {
      return 'invalid_request';
    }
    return client.setBackgroundSound({ sessionId: settings.sessionId, backgroundEnabled: settings.backgroundEnabled });
  });
  ipcMain.handle(feedChannels.buildingOrder, (event, order: BuildingOrder): Promise<OrderResult> | OrderResult => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof order?.matchId !== 'string' ||
      typeof order.buildingId !== 'string' ||
      !order.buildingId
    )
      return { ok: false, reason: 'invalid_request' };
    return recordManual(
      order,
      () => client.orderBuilding(order),
      () => agent.takeOverProduction(order.matchId, order.buildingId),
    );
  });
  ipcMain.handle(feedChannels.playerOrder, (event, order: PlayerOrder): Promise<OrderResult> | OrderResult => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof order?.matchId !== 'string' ||
      (order.action?.type !== 'activate_protocol' && order.action?.type !== 'select_protocol')
    )
      return { ok: false, reason: 'invalid_request' };
    return recordManual(order, () => client.orderPlayer(order));
  });
  ipcMain.handle(feedChannels.unitOrder, async (event, payload?: UnitOrder): Promise<OrderResult> => {
    const current = window;
    if (!current || event.sender !== current.webContents || event.senderFrame !== event.sender.mainFrame) {
      return { ok: false, reason: 'invalid_request' };
    }
    const order = parseUnitOrder(payload);
    if (!order) return { ok: false, reason: 'invalid_request' };
    const reason = unitOrderFailure(client.feed, order, nativeAvailable, client.matchMap);
    if (reason) {
      journal.add(manualEntry(order, currentSnapshot(), unitLabel), {
        state: 'not_sent',
        reason:
          reason === 'snapshot_unavailable' && currentSnapshot()?.freshness === 'stale' ? 'snapshot_stale' : reason,
      });
      return { ok: false, reason };
    }
    const controller = new AbortController();
    const cancelOrder = () => controller.abort();
    current.once('closed', cancelOrder);
    try {
      return await recordManual(
        order,
        () => client.orderUnit(order, controller.signal),
        () => {
          const { action, unitId } = order;
          const ids =
            action.type === 'route' || action.type === 'formation' || action.type === 'group'
              ? routeActors(action)
              : [];
          for (const id of new Set([unitId, ...ids])) takeOverUnit(order.matchId, id);
        },
        () => {
          if (controller.signal.aborted) return { ok: false, reason: 'request_failed' };
          const reason = unitOrderFailure(client.feed, order, nativeAvailable, client.matchMap);
          if (reason) return { ok: false, reason };
        },
      );
    } finally {
      current.removeListener('closed', cancelOrder);
    }
  });
  if (quitting) return;
  createWindow();
  live.start();
}

function startDesktop() {
  let home;
  try {
    home = claimDesktop(app);
  } catch (error) {
    dialog.showErrorBox(
      tr('native.cannotInitializeTheRa3AgentUser'),
      error instanceof Error ? error.message : String(error),
    );
    app.exit(1);
    return;
  }
  if (!home) {
    // quit() still reaches ready and opens the primary's Chromium caches.
    app.exit(0);
    return;
  }

  const ready = app.whenReady().then(() => initialize(home));
  async function activate() {
    // A second launch can arrive while the library and advisor are still loading.
    await ready;
    if (quitting) return;
    if (!window && process.platform === 'darwin') {
      await advisor?.load();
      if (!quitting && !window) createWindow();
    }
    // GameDock switches the active window without replacing its web contents.
    if (!quitting) focusDesktop(window);
  }
  app.on('second-instance', activate);
  app.on('activate', activate);
  app.once('before-quit', event => {
    quitting = true;
    dock?.close();
    advisor?.close();
    const reportsClosed = bots?.close();
    event.preventDefault();
    const stopped = live.close();
    void Promise.allSettled([stopped, launcher.close(), reportsClosed, history?.flush()]).then(() => app.quit());
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

startDesktop();
