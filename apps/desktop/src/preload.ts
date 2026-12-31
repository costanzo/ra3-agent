import { contextBridge, ipcRenderer } from 'electron';
import { feedChannels, type DesktopApi, type DockState } from './feed';
import { orderedFeed, watchFrames, type FeedBatch, type WatchFeed } from './feed-ipc';
import { agentChannels, type AgentStatus } from './agent-api';
import { commandHistoryChannels, type CommandHistoryChange } from './command-history';
import { unitRosterChannels, type UnitRosterView } from './unit-roster';

import { botChannels, type BotLibrary } from './bot-api';
import { advisorChannels, type AdvisorState } from './advisor-api';

import { languageChannels } from './i18n/languages';

const onFeedBatch: WatchFeed = callback => {
  const sync = () => ipcRenderer.send(feedChannels.sync);
  const accept = orderedFeed(callback, sync);
  const receive = (_event: Electron.IpcRendererEvent, batch: FeedBatch) => accept(batch);
  ipcRenderer.on(feedChannels.changed, receive);
  sync();
  return () => ipcRenderer.removeListener(feedChannels.changed, receive);
};

const api: DesktopApi = {
  getLanguage: () => ipcRenderer.invoke(languageChannels.read),
  setLanguage: preference => ipcRenderer.invoke(languageChannels.save, preference),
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
  getMatchHistory: () => ipcRenderer.invoke(botChannels.history),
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
  setBackgroundSound: settings => ipcRenderer.invoke(feedChannels.sound, settings),
  orderBuilding: order => ipcRenderer.invoke(feedChannels.buildingOrder, order),
  orderPlayer: order => ipcRenderer.invoke(feedChannels.playerOrder, order),
  orderUnit: order => ipcRenderer.invoke(feedChannels.unitOrder, order),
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
  onFeedBatch,
  onFeedChanged: callback => watchFrames(onFeedBatch, frames => callback(frames.at(-1)!)),
};

contextBridge.exposeInMainWorld('ra3', api);

// Restore the existing per-window preference before React mounts. Only the main
// process owns the child, including across reloads of the renderer.
ipcRenderer.send(botChannels.ready, localStorage.getItem('desktop-demo') === 'true');
