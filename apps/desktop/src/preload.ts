import { contextBridge, ipcRenderer } from 'electron';
import { feedChannels, type DesktopApi, type Feed } from './feed';
import { agentChannels, type AgentStatus } from './agent-api';

const api: DesktopApi = {
  getFeed: () => ipcRenderer.invoke(feedChannels.get),
  setBackgroundSound: (settings) => ipcRenderer.invoke(feedChannels.sound, settings),
  orderProduction: (order) => ipcRenderer.invoke(feedChannels.production, order),
  orderHud: (order) => ipcRenderer.invoke(feedChannels.hud, order),
  orderUnit: (order) => ipcRenderer.invoke(feedChannels.unitOrder, order),
  orderNativeUnit: (order) => ipcRenderer.invoke(feedChannels.nativeOrder, order),
  getAgentStatus: () => ipcRenderer.invoke(agentChannels.get),
  setAgentMode: (mode, matchId) => ipcRenderer.invoke(agentChannels.mode, mode, matchId),
  setAgentReinforcements: (enabled, matchId) => ipcRenderer.invoke(agentChannels.reinforcement, enabled, matchId),
  setAgentScouting: (enabled, matchId) => ipcRenderer.invoke(agentChannels.scouting, enabled, matchId),
  setAgentOpening: (plan, matchId) => ipcRenderer.invoke(agentChannels.opening, plan, matchId),
  onAgentStatusChanged(callback) {
    const receive = (_event: Electron.IpcRendererEvent, status: AgentStatus) => callback(status);
    ipcRenderer.on(agentChannels.changed, receive);
    return () => ipcRenderer.removeListener(agentChannels.changed, receive);
  },
  onFeedChanged(callback) {
    const receive = (_event: Electron.IpcRendererEvent, feed: Feed) => callback(feed);
    ipcRenderer.on(feedChannels.changed, receive);
    return () => ipcRenderer.removeListener(feedChannels.changed, receive);
  },
};

contextBridge.exposeInMainWorld('ra3', api);
