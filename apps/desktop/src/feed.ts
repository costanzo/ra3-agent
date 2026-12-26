export type * from '@runtime/feed';
import type {
  Feed,
  DesktopMatchMap,
  CameraFocus,
  CameraFailure,
  SoundFailure,
  SoundSettings,
  ProductionOrder,
  ProductionResult,
  HudOrder,
  HudOrderResult,
  UnitOrder,
  UnitOrderResult,
  NativeUnitRequest,
  NativeUnitResult,
} from '@runtime/feed';
import type { AgentMode, AgentStatus } from './agent-api';
import type { CommandHistoryChange, CommandHistoryPage, CommandHistoryQuery } from './command-history';
import type { NamedOrderTarget, UnitRosterView } from './unit-roster';

import type { BotLibrary, BotReply, BotRequest } from './bot-api';
import type { RecordRow } from './match-history';
import type { AdvisorReply, AdvisorRequest, AdvisorState } from './advisor-api';

export function canTakeControl(feed: Feed, agent?: AgentStatus) {
  return (
    feed.connection === 'connected' &&
    feed.status.gamePhase === 'in_match' &&
    feed.status.buildSupport === 'supported' &&
    feed.snapshot?.freshness === 'fresh' &&
    !!agent?.canControl &&
    agent.canObserve &&
    agent.matchId === feed.status.matchId &&
    agent.matchId === feed.snapshot.matchId &&
    agent.bot?.sequence !== undefined
  );
}

// A background demo must not create history or incur model charges. Once joined,
// keep the same match available for manual play even if the bot stops.
export function joinedMatchId(feed: Feed, botRunning: boolean, previous: string | null) {
  if (feed.connection !== 'connected' || feed.status.gamePhase !== 'in_match') return null;
  const { source, matchId } = feed.status;
  return source === 'demo' && !botRunning && previous !== matchId ? null : matchId;
}

export type DockState = { width: number; height: number } | { error?: string };
export type DockAction = 'enter' | 'leave' | 'minimize' | 'close';

export interface DesktopApi {
  gameDock(action: DockAction): void;
  onGameDockChanged(callback: (state: DockState) => void): () => void;
  getAdvisor(): Promise<AdvisorState>;
  requestAdvisor(request: AdvisorRequest): Promise<AdvisorReply>;
  onAdvisorChanged(callback: (state: AdvisorState) => void): () => void;
  matchDiagnostics(action: 'export' | 'open'): Promise<BotReply>;
  getMatchHistory(): Promise<{ records: RecordRow[]; incomplete?: boolean }>;
  archiveMatch(segment: RecordRow): Promise<RecordRow[]>;
  getBotLibrary(): Promise<BotLibrary>;
  onBotLibraryChanged(callback: (library: BotLibrary) => void): () => void;
  requestBot(request: BotRequest): Promise<BotReply>;
  getFeed(): Promise<Feed>;
  getMatchMap(matchId: string): Promise<DesktopMatchMap | null>;
  focusCamera(request: CameraFocus): Promise<CameraFailure | null>;
  onFeedChanged(callback: (feed: Feed) => void): () => void;
  getUnitRoster(): Promise<UnitRosterView>;
  onUnitRosterChanged(callback: (roster: UnitRosterView) => void): () => void;
  resolveOrderTarget(matchId: string, name: string): Promise<NamedOrderTarget>;
  setBackgroundSound(settings: SoundSettings): Promise<SoundFailure | null>;
  orderProduction(order: ProductionOrder): Promise<ProductionResult>;
  orderHud(order: HudOrder): Promise<HudOrderResult>;
  orderUnit(order: UnitOrder): Promise<UnitOrderResult>;
  orderNativeUnit(order: NativeUnitRequest): Promise<NativeUnitResult>;
  getCommandHistory(query?: CommandHistoryQuery): Promise<CommandHistoryPage>;
  onCommandHistoryChanged(callback: (change: CommandHistoryChange) => void): () => void;
  getAgentStatus(): Promise<AgentStatus>;
  onAgentStatusChanged(callback: (status: AgentStatus) => void): () => void;
  setAgentMode(mode: AgentMode, matchId: string | null): Promise<AgentStatus>;
}

export const feedChannels = {
  dock: 'ra3:dock',
  layout: 'ra3:dock:layout',
  get: 'ra3:feed:get',
  map: 'ra3:map:get',
  camera: 'ra3:camera:focus',
  changed: 'ra3:feed:changed',
  sound: 'ra3:sound:set',
  production: 'ra3:production:order',
  hud: 'ra3:hud:order',
  unitOrder: 'ra3:unit:order',
  nativeOrder: 'ra3:unit:native-order',
} as const;

declare global {
  interface Window {
    ra3: DesktopApi;
  }
}
