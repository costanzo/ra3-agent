import { contextBridge, ipcRenderer } from 'electron';
import { feedChannels, type DesktopApi, type DockState, type Feed } from './feed';
import { agentChannels, type AgentStatus } from './agent-api';
import { commandHistoryChannels, type CommandHistoryChange } from './command-history';
import { unitRosterChannels, type UnitRosterView } from './unit-roster';

import { botChannels, type BotLibrary } from './bot-api';
import { advisorChannels, type AdvisorState } from './advisor-api';

const api: DesktopApi = {
  gameDock: action => ipcRenderer.send(feedChannels.dock, action),
  onGameDockChanged(callback) {
    const receive = (_event: Electron.IpcRendererEvent, state: DockState) => callback(state);
    ipcRenderer.on(feedChannels.layout, receive);
    return () => ipcRenderer.removeListener(feedChannels.layout, receive);
  },
  getAdvisor: () => ipcRenderer.invoke(advisorChannels.get),
  requestAdvisor: request => ipcRenderer.invoke(advisorChannels.request, request),
  onAdvisorChanged(callback) {
    const receive = (_event: Electron.IpcRendererEvent, state: AdvisorState) => callback(state);
    ipcRenderer.on(advisorChannels.changed, receive);
    return () => ipcRenderer.removeListener(advisorChannels.changed, receive);
  },
  matchDiagnostics: action => ipcRenderer.invoke(botChannels.diagnostics, action),
  async getMatchHistory() {
    const key = 'desktop-observations';
    const legacy = localStorage.getItem(key);
    const { records, migrated, incomplete } = await ipcRenderer.invoke(botChannels.history, legacy);
    // Retire only the exact value that the main process successfully committed.
    if (migrated && localStorage.getItem(key) === legacy) localStorage.removeItem(key);
    return { records, incomplete };
  },
  archiveMatch: segment => ipcRenderer.invoke(botChannels.archive, segment),
  getBotLibrary: () => ipcRenderer.invoke(botChannels.get),
  requestBot: request => ipcRenderer.invoke(botChannels.request, request),
  onBotLibraryChanged(callback) {
    const receive = (_event: Electron.IpcRendererEvent, library: BotLibrary) => callback(library);
    ipcRenderer.on(botChannels.change, receive);
    return () => ipcRenderer.removeListener(botChannels.change, receive);
  },
  getFeed: () => ipcRenderer.invoke(feedChannels.get),
  getMatchMap: matchId => ipcRenderer.invoke(feedChannels.map, matchId),
  focusCamera: request => ipcRenderer.invoke(feedChannels.camera, request),
  getUnitRoster: () => ipcRenderer.invoke(unitRosterChannels.get),
  onUnitRosterChanged(callback) {
    const receive = (_event: Electron.IpcRendererEvent, roster: UnitRosterView) => callback(roster);
    ipcRenderer.on(unitRosterChannels.changed, receive);
    return () => ipcRenderer.removeListener(unitRosterChannels.changed, receive);
  },
  resolveOrderTarget: (matchId, name) => ipcRenderer.invoke(unitRosterChannels.resolve, matchId, name),
  setBackgroundSound: settings => ipcRenderer.invoke(feedChannels.sound, settings),
  orderProduction: order => ipcRenderer.invoke(feedChannels.production, order),
  orderHud: order => ipcRenderer.invoke(feedChannels.hud, order),
  orderUnit: order => ipcRenderer.invoke(feedChannels.unitOrder, order),
  orderNativeUnit: order => ipcRenderer.invoke(feedChannels.nativeOrder, order),
  getCommandHistory: query => ipcRenderer.invoke(commandHistoryChannels.get, query),
  onCommandHistoryChanged(callback) {
    const receive = (_event: Electron.IpcRendererEvent, change: CommandHistoryChange) => callback(change);
    ipcRenderer.on(commandHistoryChannels.changed, receive);
    return () => ipcRenderer.removeListener(commandHistoryChannels.changed, receive);
  },
  getAgentStatus: () => ipcRenderer.invoke(agentChannels.get),
  setAgentMode: (mode, matchId) => ipcRenderer.invoke(agentChannels.mode, mode, matchId),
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

// Restore the existing per-window preference before React mounts. Only the main
// process owns the child, including across reloads of the renderer.
ipcRenderer.send(botChannels.ready, localStorage.getItem('desktop-demo') === 'true');
