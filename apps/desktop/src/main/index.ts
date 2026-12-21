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
import { MatchDiagnostics } from './match-diagnostics';
import { agentChannels } from '../agent-api';
import { commandHistoryChannels, commandStates, type CommandHistoryQuery } from '../command-history';
import { parseOpeningPlan } from '../opening-plan';
import {
  feedChannels,
  type CameraFocus,
  type Feed,
  type HudOrder,
  type HudOrderResult,
  type NativeAbilityTarget,
  type NativeUnitFailure,
  type NativeUnitRequest,
  type NativeUnitResult,
  type ProductionOrder,
  type ProductionResult,
  type SoundFailure,
  type SoundSettings,
  type UnitOrder,
  type UnitOrderResult,
} from '../feed';
import { LiveSession } from '@runtime/live-session';
import { readFrame } from '@runtime/adapters/bridge-adapter';
import { checkAttack } from '@runtime/core/attack';
import { externalProfile } from '@runtime/bot/manager';
import { agentProfiles, configureAgent } from '@runtime/index';
import type { Intent } from '@runtime/core/contracts';
import { CommandJournal, manualCommandResult } from './command-journal';
import { describeAgent, describeManual } from './command-labels';
import { registerScriptHandlers } from './strategy-scripts/ipc';
import { ScriptLibrary } from './strategy-scripts/library';
import { MatchRoster } from './match-roster';
import { unitRosterChannels } from '../unit-roster';

if (process.platform === 'win32') app.setAppUserModelId('com.costanzo.ra3-agent');
const iconPath = join(__dirname, process.platform === 'win32' ? '../icon.ico' : '../icon.png');

let window: DesktopWindow | null = null;
let dock: GameDock | undefined;
let scriptLibrary: ScriptLibrary | undefined;
let diagnostics: MatchDiagnostics | undefined;
let advisor: AdvisorHost | undefined;
const nativeAvailable = process.platform === 'win32';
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
  createAgent: configureAgent(agentProfiles, app.commandLine.getSwitchValue('agent-strategy') || undefined),
  offline: () => !!bots?.offline,
  beforeFrame(feed, frame, pollMs) {
    diagnostics?.observe(feed, pollMs);
    roster.receive(feed, frame.world !== null, nativeAvailable);
    if (feed.connection === 'connected')
      journal.setMatch(feed.status.gamePhase === 'in_match' ? feed.status.matchId : null);
  },
  afterFrame(feed, frame) {
    dock?.receive(feed);
    advisor?.receive(frame);
    syncAgentSquad();
    if (window && !window.isDestroyed()) window.webContents.send(feedChannels.changed, feed);
  },
  onStatus(status) {
    diagnostics?.agent(status);
    syncAgentSquad();
    if (window && !window.isDestroyed()) window.webContents.send(agentChannels.changed, status);
  },
  onCommand(intent, update) {
    if (update.state === 'sending') {
      const id = journal.add(describeAgent(intent, currentSnapshot(), unitLabel), update);
      if (id !== undefined) agentEntries.set(intent, id);
    } else {
      journal.update(agentEntries.get(intent), update);
    }
  },
  defaultScript: () => scriptLibrary?.defaultScript() ?? null,
  async confirmTakeover() {
    const current = window;
    if (!current || current.isDestroyed()) return false;
    const answer = await dialog.showMessageBox(current, {
      type: 'question',
      message: '另一个程序正在指挥本局。',
      detail: '接管后，原程序将停止指挥。',
      buttons: ['取消', '接管指挥'],
      defaultId: 0,
      cancelId: 0,
    });
    return answer.response === 1 && window === current && !current.isDestroyed();
  },
  onControlError(reason) {
    if (!window || window.isDestroyed()) return;
    void dialog.showMessageBox(window, {
      type: 'warning',
      message: reason === 'control_lost' ? '本局指挥权已失效。' : '无法取得指挥权。',
      detail: '请检查启动器连接和对局状态，再重新接管。',
    });
  },
});
const { agent, client } = live;

function activeFrame() {
  return live.frame();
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

type ManualOrder = ProductionOrder | HudOrder | UnitOrder | NativeUnitRequest;
type ManualResult = ProductionResult | HudOrderResult | UnitOrderResult | NativeUnitResult;

async function recordManual<T extends ManualResult>(
  order: ManualOrder,
  run: () => Promise<T>,
  busy: T,
  takeOver?: () => void,
  preflight?: () => T | undefined,
): Promise<T> {
  if (bots?.offline) return busy;
  const id = journal.add(describeManual(order, currentSnapshot(), unitLabel), { state: 'queued' });
  let started = false;
  try {
    const result = await live.manual<T>(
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

function parseNativeOrder(order?: NativeUnitRequest): NativeUnitRequest | undefined {
  if (!order || typeof order !== 'object' || typeof order.matchId !== 'string') return;
  const { matchId } = order;
  if ('unitMove' in order) {
    const move = order.unitMove;
    if (
      !move ||
      typeof move !== 'object' ||
      !Number.isInteger(move.unitId) ||
      move.unitId <= 0 ||
      move.unitId >= 0xffffffff
    )
      return;
    if ('target' in move) {
      if ('direction' in move || !move.target) return;
      const { x, y } = move.target;
      if (![x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 65536)) return;
      return { matchId, unitMove: { unitId: move.unitId, target: { x, y } } };
    }
    if (['up', 'down', 'left', 'right'].includes(move.direction)) {
      return { matchId, unitMove: { unitId: move.unitId, direction: move.direction } };
    }
    return;
  }
  const { unitId, action } = order;
  if (!Number.isInteger(unitId)) return;
  if (action?.type === 'attack') {
    const { playerId, targetId, targetType } = action;
    if (
      unitId > 0 &&
      unitId < 0xffffffff &&
      Number.isInteger(playerId) &&
      playerId >= 0 &&
      playerId <= 0xffffffff &&
      Number.isInteger(targetId) &&
      targetId > 0 &&
      targetId < 0xffffffff &&
      targetId !== unitId &&
      (targetType === 'unit' || targetType === 'building')
    ) {
      return { matchId, unitId, action: { type: 'attack', playerId, targetId, targetType } };
    }
    return;
  }
  if (action?.type === 'set_stance' && ['aggressive', 'guard', 'hold_ground', 'hold_fire'].includes(action.stance)) {
    return { matchId, unitId, action: { type: action.type, stance: action.stance } };
  }
  if (action?.type === 'set_mode' && typeof action.alternate === 'boolean') {
    return { matchId, unitId, action: { type: action.type, alternate: action.alternate } };
  }
  if (action?.type === 'use_ability' && typeof action.abilityId === 'string') {
    const target = parseAbilityTarget(action.target);
    if (target) return { matchId, unitId, action: { type: action.type, abilityId: action.abilityId, target } };
  }
}

function parseAbilityTarget(target?: NativeAbilityTarget): NativeAbilityTarget | undefined {
  if (target?.type === 'none') return { type: 'none' };
  if (
    target?.type === 'unit' &&
    Number.isInteger(target.targetId) &&
    target.targetId > 0 &&
    target.targetId < 0xffffffff
  ) {
    return { type: 'unit', targetId: target.targetId };
  }
  if (target?.type === 'position') {
    const { x, y, z } = target;
    if ([x, y, z].every(value => Number.isFinite(value) && Math.abs(value) <= 65536)) {
      return { type: 'position', x, y, z };
    }
  }
}

function nativeOrderFailure(feed: Feed, order: NativeUnitRequest, unitId: number): NativeUnitFailure | undefined {
  if (
    !nativeAvailable ||
    feed.connection !== 'connected' ||
    feed.status.source !== 'native' ||
    feed.status.buildSupport !== 'supported'
  )
    return 'unsupported_source';
  if (feed.status.matchId !== order.matchId) return 'match_changed';
  if (feed.snapshot?.freshness !== 'fresh') return 'snapshot_unavailable';
  const unit = feed.snapshot.units.find(unit => unit.nativeId === unitId);
  if (!unit) return 'unit_unavailable';
  if ('action' in order) {
    const control = unit.nativeControl;
    const action = order.action;
    if (action.type === 'attack') {
      if (!control?.directAttack) return 'command_rejected';
      const frame = readFrame(feed, Date.now(), nativeAvailable);
      if (!frame.world) return 'snapshot_unavailable';
      if (checkAttack(frame, String(unitId), { ...action, targetId: String(action.targetId) }))
        return 'target_unavailable';
      return;
    }
    const supported =
      action.type === 'set_stance'
        ? control?.stance
        : action.type === 'set_mode'
          ? control?.mode
          : control?.abilities?.some(ability => ability.id === action.abilityId);
    if (!supported) return 'command_rejected';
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
  if (nativeAvailable) {
    dock = new GameDock(
      options,
      webPreferences,
      () => launcher.executable(),
      next => {
        window = next;
      },
    );
  }
  const current = dock?.normal ?? new BrowserWindow({ ...options, webPreferences });
  current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  current.webContents.on('will-navigate', event => event.preventDefault());
  current.on('closed', () => {
    if (window?.webContents === current.webContents) {
      dock = undefined;
      window = null;
      advisor?.close();
      live.pause();
    }
  });
  window = current;
  void current.webContents.loadFile(join(__dirname, '../renderer/index.html'));
}

void app.whenReady().then(async () => {
  if (process.platform === 'win32') Menu.setApplicationMenu(null);
  app.dock?.setIcon(iconPath);
  let paths;
  try {
    paths = await desktopHome(app.commandLine.hasSwitch('user-data-dir') ? app.getPath('userData') : undefined);
  } catch (error) {
    dialog.showErrorBox('无法初始化 RA3 Agent 用户目录', error instanceof Error ? error.message : String(error));
    app.quit();
    return;
  }
  process.env.RA3_AGENT_HOME = paths.root;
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
      return { ok: false, reason: '诊断请求无效。' };
    }
    try {
      if (action === 'open') {
        await mkdir(incidentDirectory, { recursive: true });
        const reason = await shell.openPath(incidentDirectory);
        return reason ? { ok: false, reason } : { ok: true };
      }
      if (action !== 'export') return { ok: false, reason: '诊断请求无效。' };
      const file = await dialog.showSaveDialog(current, {
        title: '导出故障报告',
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
        reason: (error as NodeJS.ErrnoException).code === 'EEXIST' ? '文件已存在，请选择新文件名。' : String(error),
      };
    }
  });
  scriptLibrary = new ScriptLibrary(paths.strategyScripts, join(__dirname, 'strategy-worker.cjs'));
  await scriptLibrary.initialize();
  bots = new LocalBotLibrary(
    paths.robots,
    __dirname,
    bot => {
      live.pause();
      agent.selectBot(
        bot ? externalProfile(bot.entry, bots?.recorder.write, { ...bot, onCleanup: live.trackCleanup }) : undefined,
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
    dialog.showErrorBox('无法读取机器人列表', error instanceof Error ? error.message : String(error));
  }
  registerBotHandlers(bots, launcher, () => window, paths);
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
  await advisor.load();
  ipcMain.handle(advisorChannels.get, event => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) return;
    return advisor?.state;
  });
  ipcMain.handle(advisorChannels.request, async (event, request: AdvisorRequest) => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) return;
    if (request?.type === 'export' && advisor && window) {
      const report = advisor.report(request.matchId);
      if (!report) return { ok: false, reason: '本局尚无分析记录。' };
      try {
        const file = await dialog.showSaveDialog(window, {
          title: '导出参谋分析',
          defaultPath: join(paths.reports, 'battle-' + Date.now() + '.json'),
          filters: [{ name: 'JSON', extensions: ['json'] }],
        });
        if (!file.canceled && file.filePath) await writeFile(file.filePath, report, { flag: 'wx' });
        return { ok: true, state: advisor.state };
      } catch {
        return { ok: false, reason: '请用新文件名保存分析记录。' };
      }
    }
    return advisor?.request(request);
  });
  registerScriptHandlers(
    scriptLibrary,
    agent,
    event => event.sender === window?.webContents && event.senderFrame === event.sender.mainFrame,
    activeFrame,
  );
  ipcMain.on(feedChannels.dock, (event, action: unknown) => {
    if (event.sender === window?.webContents && event.senderFrame === event.sender.mainFrame)
      dock?.action(action, client.feed);
  });
  ipcMain.handle(feedChannels.get, () => client.feed);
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
  ipcMain.handle(unitRosterChannels.resolve, (event, matchId: unknown, name: unknown) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof matchId !== 'string' ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 80
    ) {
      return { ok: false, reason: 'unknown_name' };
    }
    const frame = activeFrame();
    return roster.resolve(matchId, name, frame.matchId === matchId ? frame.world?.sequence : undefined);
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
    if (mode === 'paused') return live.pause();
    agent.receive(activeFrame());
    if (mode === 'control' && bots?.state.activeId && agent.status.bot?.sequence === undefined) return agent.status;
    if (mode === 'control') {
      if (!agent.status.canControl) return agent.status;
      return live.enable(matchId, () => agent.setMode('control', matchId));
    }
    return live.observe(matchId);
  });
  ipcMain.handle(agentChannels.reinforcement, (event, enabled: unknown, matchId: unknown) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof enabled !== 'boolean' ||
      (matchId !== null && typeof matchId !== 'string')
    )
      return agent.status;
    if (bots?.offline) return agent.status;
    if (enabled) agent.receive(activeFrame());
    return agent.setReinforcements(enabled, matchId);
  });
  ipcMain.handle(agentChannels.assault, (event, enabled: unknown, matchId: unknown) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof enabled !== 'boolean' ||
      (matchId !== null && typeof matchId !== 'string')
    )
      return agent.status;
    if (bots?.offline) return agent.status;
    if (!enabled) return agent.setAssault(false, matchId);
    agent.receive(activeFrame());
    if (!agent.status.assault.canStart) return agent.status;
    return live.enable(matchId, () => agent.setAssault(true, matchId));
  });
  ipcMain.handle(agentChannels.scouting, (event, enabled: unknown, matchId: unknown) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof enabled !== 'boolean' ||
      (matchId !== null && typeof matchId !== 'string')
    )
      return agent.status;
    if (bots?.offline) return agent.status;
    if (enabled) agent.receive(activeFrame());
    return agent.setScouting(enabled, matchId);
  });
  ipcMain.handle(agentChannels.opening, (event, value: unknown, matchId: unknown) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      (matchId !== null && typeof matchId !== 'string')
    )
      return agent.status;
    if (bots?.offline) return agent.status;
    if (value === null) return agent.setOpening(null, matchId);
    agent.receive(activeFrame());
    const plan = parseOpeningPlan(value, agent.status.opening.steps);
    if (!plan) return agent.status;
    return agent.setOpening(plan, matchId);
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
  ipcMain.handle(
    feedChannels.production,
    (event, order: ProductionOrder): Promise<ProductionResult> | ProductionResult => {
      if (
        event.sender !== window?.webContents ||
        event.senderFrame !== event.sender.mainFrame ||
        typeof order?.matchId !== 'string' ||
        typeof order.buildingId !== 'string'
      ) {
        return { ok: false, reason: 'invalid_request' };
      }
      return recordManual<ProductionResult>(
        order,
        () => client.orderProduction(order),
        { ok: false, reason: 'input_busy' },
        () => agent.takeOverProduction(order.matchId, order.buildingId),
      );
    },
  );
  ipcMain.handle(feedChannels.hud, (event, order?: HudOrder): Promise<HudOrderResult> | HudOrderResult => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof order?.matchId !== 'string'
    ) {
      return { ok: false, reason: 'invalid_request' };
    }
    return recordManual<HudOrderResult>(order, () => client.orderHud(order), { ok: false, reason: 'input_busy' });
  });
  ipcMain.handle(feedChannels.unitOrder, (event, order: UnitOrder): Promise<UnitOrderResult> | UnitOrderResult => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) {
      return { ok: false, reason: 'invalid_request' };
    }
    if (typeof order?.matchId !== 'string' || typeof order.unitId !== 'string') {
      return { ok: false, reason: 'invalid_request' };
    }
    return recordManual<UnitOrderResult>(
      order,
      () => client.orderUnit(order),
      { ok: false, reason: 'input_busy' },
      () => takeOverUnit(order.matchId, order.unitId),
    );
  });
  ipcMain.handle(feedChannels.nativeOrder, async (event, payload?: NativeUnitRequest): Promise<NativeUnitResult> => {
    const current = window;
    if (!current || event.sender !== current.webContents || event.senderFrame !== event.sender.mainFrame) {
      return { ok: false, reason: 'invalid_request' };
    }
    const order = parseNativeOrder(payload);
    if (!order) return { ok: false, reason: 'invalid_request' };
    const unitId = 'unitMove' in order ? order.unitMove.unitId : order.unitId;
    const reason = nativeOrderFailure(client.feed, order, unitId);
    if (reason) {
      journal.add(describeManual(order, currentSnapshot(), unitLabel), {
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
      return await recordManual<NativeUnitResult>(
        order,
        () => client.orderNativeUnit(order, controller.signal),
        { ok: false, reason: 'input_busy' },
        () => takeOverUnit(order.matchId, unitId.toString()),
        () => {
          if (controller.signal.aborted) return { ok: false, reason: 'request_failed' };
          const reason = nativeOrderFailure(client.feed, order, unitId);
          if (reason) return { ok: false, reason };
        },
      );
    } finally {
      current.removeListener('closed', cancelOrder);
    }
  });
  createWindow();
  live.start();
  app.on('activate', () => {
    if (!window) createWindow();
  });
});

app.once('before-quit', event => {
  dock?.close();
  advisor?.close();
  bots?.close();
  event.preventDefault();
  const stopped = live.close();
  scriptLibrary?.close();
  void Promise.allSettled([stopped, launcher.close()]).then(() => app.quit());
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
