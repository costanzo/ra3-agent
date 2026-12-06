import { join } from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { agentChannels } from '../agent-api';
import { parseOpeningPlan } from '../opening-plan';
import { feedChannels, type Feed, type HudOrder, type HudOrderResult, type NativeAbilityTarget, type NativeUnitFailure, type NativeUnitRequest, type NativeUnitResult, type ProductionOrder, type ProductionResult, type SoundFailure, type SoundSettings, type UnitOrder, type UnitOrderResult } from '../feed';
import { BridgeClient } from './bridge-client';
import { readFrame, sendIntent } from './agent/adapters/bridge-adapter';
import { CommandGate } from './agent/core/command-executor';
import { createAgent } from './agent';

const iconPath = join(__dirname, '../icon.png');

let window: BrowserWindow | null = null;
const nativeAvailable = process.platform === 'win32';
const commands = new CommandGate();
const client: BridgeClient = new BridgeClient((feed) => {
  agent.receive(readFrame(feed, Date.now(), nativeAvailable));
  if (window && !window.isDestroyed()) window.webContents.send(feedChannels.changed, feed);
});
const agent = createAgent(
  intent => commands.agent(() => sendIntent(client, intent, Date.now(), nativeAvailable)),
  status => {
    if (window && !window.isDestroyed()) window.webContents.send(agentChannels.changed, status);
  },
);

function parseNativeOrder(order?: NativeUnitRequest): NativeUnitRequest | undefined {
  if (!order || typeof order !== 'object' || typeof order.matchId !== 'string') return;
  const { matchId } = order;
  if ('unitMove' in order) {
    const move = order.unitMove;
    if (move && Number.isInteger(move.unitId) && ['up', 'down', 'left', 'right'].includes(move.direction)) {
      return { matchId, unitMove: { unitId: move.unitId, direction: move.direction } };
    }
    return;
  }
  const { unitId, action } = order;
  if (!Number.isInteger(unitId)) return;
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
  if (target?.type === 'unit' && Number.isInteger(target.targetId) && target.targetId > 0 && target.targetId < 0xffffffff) {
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
  if (!nativeAvailable || feed.connection !== 'connected' || feed.status.source !== 'native'
    || feed.status.buildSupport !== 'supported') return 'unsupported_source';
  if (feed.status.matchId !== order.matchId) return 'match_changed';
  if (feed.snapshot?.freshness !== 'fresh') return 'snapshot_unavailable';
  const unit = feed.snapshot.units.find(unit => unit.nativeId === unitId);
  if (!unit) return 'unit_unavailable';
  if ('action' in order) {
    const control = unit.nativeControl;
    const action = order.action;
    const supported = action.type === 'set_stance' ? control?.stance
      : action.type === 'set_mode' ? control?.mode
      : control?.abilities?.some(ability => ability.id === action.abilityId);
    if (!supported) return 'command_rejected';
  }
}

function createWindow(): void {
  const current = new BrowserWindow({
    title: 'RA3 Agent',
    icon: iconPath,
    width: 1060,
    height: 760,
    minWidth: 660,
    minHeight: 530,
    backgroundColor: '#111410',
    webPreferences: {
      preload: join(__dirname, '../preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  current.webContents.on('will-navigate', (event) => event.preventDefault());
  current.on('closed', () => {
    if (window === current) {
      window = null;
      agent.setMode('paused', null);
    }
  });
  window = current;
  void current.loadFile(join(__dirname, '../renderer/index.html'));
}

void app.whenReady().then(() => {
  app.dock?.setIcon(iconPath);
  ipcMain.handle(feedChannels.get, () => client.feed);
  ipcMain.handle(agentChannels.get, () => agent.status);
  ipcMain.handle(agentChannels.mode, (event, mode: unknown, matchId: unknown) => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame
      || (mode !== 'paused' && mode !== 'observe' && mode !== 'control')
      || (matchId !== null && typeof matchId !== 'string')) return agent.status;
    if (mode !== 'paused') agent.receive(readFrame(client.feed, Date.now(), nativeAvailable));
    return agent.setMode(mode, matchId);
  });
  ipcMain.handle(agentChannels.reinforcement, (event, enabled: unknown, matchId: unknown) => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame
      || typeof enabled !== 'boolean' || (matchId !== null && typeof matchId !== 'string')) return agent.status;
    if (enabled) agent.receive(readFrame(client.feed, Date.now(), nativeAvailable));
    return agent.setReinforcements(enabled, matchId);
  });
  ipcMain.handle(agentChannels.scouting, (event, enabled: unknown, matchId: unknown) => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame
      || typeof enabled !== 'boolean' || (matchId !== null && typeof matchId !== 'string')) return agent.status;
    if (enabled) agent.receive(readFrame(client.feed, Date.now(), nativeAvailable));
    return agent.setScouting(enabled, matchId);
  });
  ipcMain.handle(agentChannels.opening, (event, value: unknown, matchId: unknown) => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame
      || (matchId !== null && typeof matchId !== 'string')) return agent.status;
    if (value === null) return agent.setOpening(null, matchId);
    agent.receive(readFrame(client.feed, Date.now(), nativeAvailable));
    const plan = parseOpeningPlan(value, agent.status.opening.steps);
    if (!plan) return agent.status;
    return agent.setOpening(plan, matchId);
  });
  ipcMain.handle(feedChannels.sound, (event, settings?: SoundSettings): Promise<SoundFailure | null> | SoundFailure => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame
      || typeof settings?.sessionId !== 'string' || typeof settings.backgroundEnabled !== 'boolean') {
      return 'invalid_request';
    }
    return client.setBackgroundSound({ sessionId: settings.sessionId, backgroundEnabled: settings.backgroundEnabled });
  });
  ipcMain.handle(feedChannels.production, (event, order: ProductionOrder): Promise<ProductionResult> | ProductionResult => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame
      || typeof order?.matchId !== 'string' || typeof order.buildingId !== 'string') {
      return { ok: false, reason: 'invalid_request' };
    }
    return commands.manual<ProductionResult>(
      () => client.orderProduction(order), { ok: false, reason: 'input_busy' },
      () => agent.takeOverProduction(order.matchId, order.buildingId),
    );
  });
  ipcMain.handle(feedChannels.hud, (event, order?: HudOrder): Promise<HudOrderResult> | HudOrderResult => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame
      || typeof order?.matchId !== 'string') {
      return { ok: false, reason: 'invalid_request' };
    }
    return commands.manual<HudOrderResult>(
      () => client.orderHud(order), { ok: false, reason: 'input_busy' },
    );
  });
  ipcMain.handle(feedChannels.unitOrder, (event, order: UnitOrder): Promise<UnitOrderResult> | UnitOrderResult => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) {
      return { ok: false, reason: 'invalid_request' };
    }
    if (typeof order?.matchId !== 'string' || typeof order.unitId !== 'string') {
      return { ok: false, reason: 'invalid_request' };
    }
    return commands.manual<UnitOrderResult>(
      () => client.orderUnit(order), { ok: false, reason: 'input_busy' },
      () => agent.takeOver(order.matchId, order.unitId),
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
    if (reason) return { ok: false, reason };
    const controller = new AbortController();
    const cancelOrder = () => controller.abort();
    current.once('closed', cancelOrder);
    try {
      return await commands.manual<NativeUnitResult>(() => {
        if (controller.signal.aborted) return Promise.resolve({ ok: false, reason: 'request_failed' });
        const reason = nativeOrderFailure(client.feed, order, unitId);
        if (reason) return Promise.resolve({ ok: false, reason });
        return client.orderNativeUnit(order, controller.signal);
      }, { ok: false, reason: 'input_busy' }, () => agent.takeOver(order.matchId, unitId.toString()));
    } finally {
      current.removeListener('closed', cancelOrder);
    }
  });
  createWindow();
  client.start();
  app.on('activate', () => {
    if (!window) createWindow();
  });
});

app.on('before-quit', () => {
  agent.setMode('paused', null);
  client.stop();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
