import { join } from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { feedChannels, type ProductionOrder, type ProductionResult, type UnitOrder, type UnitOrderResult } from '../feed';
import { BridgeClient } from './bridge-client';

const iconPath = join(__dirname, '../icon.png');

let window: BrowserWindow | null = null;
const client = new BridgeClient((feed) => {
  if (window && !window.isDestroyed()) window.webContents.send(feedChannels.changed, feed);
});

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
  createWindow();
  client.start();
  app.on('activate', () => {
    if (!window) createWindow();
  });
});

app.on('before-quit', () => client.stop());
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
