import { join } from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { feedChannels, type NativeMoveRequest, type NativeMoveResult, type ProductionOrder, type ProductionResult, type SoundFailure, type SoundSettings, type UnitOrder, type UnitOrderResult } from '../feed';
import { BridgeClient } from './bridge-client';

const iconPath = join(__dirname, '../icon.png');

let window: BrowserWindow | null = null;
const client = new BridgeClient((feed) => {
  if (window && !window.isDestroyed()) window.webContents.send(feedChannels.changed, feed);
});
let movingUnit = false;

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
  ipcMain.handle(feedChannels.nativeMove, async (event, order?: NativeMoveRequest): Promise<NativeMoveResult> => {
    const current = window;
    if (!current || event.sender !== current.webContents || event.senderFrame !== event.sender.mainFrame
      || typeof order?.matchId !== 'string' || !Number.isInteger(order.unitMove?.unitId)
      || !['up', 'down', 'left', 'right'].includes(order.unitMove.direction)) {
      return { ok: false, reason: 'invalid_request' };
    }
    const feed = client.feed;
    if (process.platform !== 'win32' || feed.connection !== 'connected' || feed.status.source !== 'native'
      || feed.status.buildSupport !== 'supported') return { ok: false, reason: 'unsupported_source' };
    if (feed.status.matchId !== order.matchId) return { ok: false, reason: 'match_changed' };
    if (feed.snapshot?.freshness !== 'fresh') return { ok: false, reason: 'snapshot_unavailable' };
    if (!feed.snapshot.units.some(unit => unit.nativeId === order.unitMove.unitId)) {
      return { ok: false, reason: 'unit_unavailable' };
    }
    if (movingUnit) return { ok: false, reason: 'input_busy' };
    movingUnit = true;
    const controller = new AbortController();
    const cancelMove = () => controller.abort();
    current.once('closed', cancelMove);
    try {
      return await client.moveNativeUnit({
        matchId: order.matchId,
        unitMove: { unitId: order.unitMove.unitId, direction: order.unitMove.direction },
      }, controller.signal);
    } finally {
      current.removeListener('closed', cancelMove);
      movingUnit = false;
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
