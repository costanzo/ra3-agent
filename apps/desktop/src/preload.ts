import { contextBridge, ipcRenderer } from 'electron';
import { feedChannels, type DesktopApi, type Feed } from './feed';

const api: DesktopApi = {
  getFeed: () => ipcRenderer.invoke(feedChannels.get),
  setBackgroundSound: (settings) => ipcRenderer.invoke(feedChannels.sound, settings),
  orderProduction: (order) => ipcRenderer.invoke(feedChannels.production, order),
  orderUnit: (order) => ipcRenderer.invoke(feedChannels.unitOrder, order),
  orderNativeUnit: (order) => ipcRenderer.invoke(feedChannels.nativeOrder, order),
  onFeedChanged(callback) {
    const receive = (_event: Electron.IpcRendererEvent, feed: Feed) => callback(feed);
    ipcRenderer.on(feedChannels.changed, receive);
    return () => ipcRenderer.removeListener(feedChannels.changed, receive);
  },
};

contextBridge.exposeInMainWorld('ra3', api);
