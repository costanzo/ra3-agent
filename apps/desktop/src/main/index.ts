import { join } from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { feedChannels, type NativeAbilityTarget, type NativeUnitRequest, type NativeUnitResult, type ProductionOrder, type ProductionResult, type SoundFailure, type SoundSettings, type UnitOrder, type UnitOrderResult } from '../feed';
import { BridgeClient } from './bridge-client';

const iconPath = join(__dirname, '../icon.png');

let window: BrowserWindow | null = null;
const client = new BridgeClient((feed) => {
  if (window && !window.isDestroyed()) window.webContents.send(feedChannels.changed, feed);
});
let pendingUnitCommand = false;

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
    if (window === current) window = null;
  });
  window = current;
  void current.loadFile(join(__dirname, '../renderer/index.html'));
}

void app.whenReady().then(() => {
  app.dock?.setIcon(iconPath);
  ipcMain.handle(feedChannels.get, () => client.feed);
  ipcMain.handle(feedChannels.sound, (event, settings?: SoundSettings): Promise<SoundFailure | null> | SoundFailure => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame
      || typeof settings?.sessionId !== 'string' || typeof settings.backgroundEnabled !== 'boolean') {
      return 'invalid_request';
    }
    return client.setBackgroundSound({ sessionId: settings.sessionId, backgroundEnabled: settings.backgroundEnabled });
  });
  ipcMain.handle(feedChannels.production, (event, order: ProductionOrder): Promise<ProductionResult> | ProductionResult => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) {
      return { ok: false, reason: 'invalid_request' };
    }
    return client.orderProduction(order);
  });
  ipcMain.handle(feedChannels.unitOrder, (event, order: UnitOrder): Promise<UnitOrderResult> | UnitOrderResult => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) {
      return { ok: false, reason: 'invalid_request' };
    }
    return client.orderUnit(order);
  });
  ipcMain.handle(feedChannels.nativeOrder, async (event, payload?: NativeUnitRequest): Promise<NativeUnitResult> => {
    const current = window;
    if (!current || event.sender !== current.webContents || event.senderFrame !== event.sender.mainFrame) {
      return { ok: false, reason: 'invalid_request' };
    }
    const order = parseNativeOrder(payload);
    if (!order) return { ok: false, reason: 'invalid_request' };
    const feed = client.feed;
    if (process.platform !== 'win32' || feed.connection !== 'connected' || feed.status.source !== 'native'
      || feed.status.buildSupport !== 'supported') return { ok: false, reason: 'unsupported_source' };
    if (feed.status.matchId !== order.matchId) return { ok: false, reason: 'match_changed' };
    if (feed.snapshot?.freshness !== 'fresh') return { ok: false, reason: 'snapshot_unavailable' };
    const unitId = 'unitMove' in order ? order.unitMove.unitId : order.unitId;
    const unit = feed.snapshot.units.find(unit => unit.nativeId === unitId);
    if (!unit) return { ok: false, reason: 'unit_unavailable' };
    if ('action' in order) {
      const control = unit.nativeControl;
      const action = order.action;
      const supported = action.type === 'set_stance' ? control?.stance
        : action.type === 'set_mode' ? control?.mode
        : control?.abilities?.some(ability => ability.id === action.abilityId);
      if (!supported) {
        return { ok: false, reason: 'command_rejected' };
      }
    }
    if (pendingUnitCommand) return { ok: false, reason: 'input_busy' };
    pendingUnitCommand = true;
    const controller = new AbortController();
    const cancelOrder = () => controller.abort();
    current.once('closed', cancelOrder);
    try {
      return await client.orderNativeUnit(order, controller.signal);
    } finally {
      current.removeListener('closed', cancelOrder);
      pendingUnitCommand = false;
    }
  });
  createWindow();
  client.start();
  app.on('activate', () => {
    if (!window) createWindow();
  });
});

app.on('before-quit', () => {
  client.stop();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
