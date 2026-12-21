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
import type {
  ScriptActivation,
  ScriptActivationResult,
  ScriptDraft,
  ScriptLibrarySnapshot,
  ScriptPreview,
  ScriptSaveResult,
  ScriptValidation,
} from './strategy-script';
import type { OpeningPlan } from './opening-plan';
import type { NamedOrderTarget, UnitRosterView } from './unit-roster';

import type { BotLibrary, BotReply, BotRequest } from './bot-api';
import type { AdvisorReply, AdvisorRequest, AdvisorState } from './advisor-api';

export type DockState = { width: number; height: number } | { error?: string };
export type DockAction = 'enter' | 'leave' | 'minimize' | 'close';

export interface DesktopApi {
  gameDock(action: DockAction): void;
  onGameDockChanged(callback: (state: DockState) => void): () => void;
  getAdvisor(): Promise<AdvisorState>;
  requestAdvisor(request: AdvisorRequest): Promise<AdvisorReply>;
  onAdvisorChanged(callback: (state: AdvisorState) => void): () => void;
  matchDiagnostics(action: 'export' | 'open'): Promise<BotReply>;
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
  getScriptLibrary(): Promise<ScriptLibrarySnapshot>;
  validateScript(draft: ScriptDraft): Promise<ScriptValidation>;
  previewScript(draft: ScriptDraft, matchId: string): Promise<ScriptPreview>;
  saveScript(draft: ScriptDraft): Promise<ScriptSaveResult>;
  activateScript(request: ScriptActivation): Promise<ScriptActivationResult>;
  setScriptPreset(id: string | null): Promise<ScriptActivationResult>;
  getAgentStatus(): Promise<AgentStatus>;
  onAgentStatusChanged(callback: (status: AgentStatus) => void): () => void;
  setAgentMode(mode: AgentMode, matchId: string | null): Promise<AgentStatus>;
  setAgentAssault(enabled: boolean, matchId: string | null): Promise<AgentStatus>;
  setAgentReinforcements(enabled: boolean, matchId: string | null): Promise<AgentStatus>;
  setAgentScouting(enabled: boolean, matchId: string | null): Promise<AgentStatus>;
  setAgentOpening(plan: OpeningPlan | null, matchId: string | null): Promise<AgentStatus>;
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
