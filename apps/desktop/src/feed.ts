import type { components } from './generated/openapi';
import type { AgentMode, AgentStatus } from './agent-api';
import type { CommandHistoryChange, CommandHistoryPage, CommandHistoryQuery } from './command-history';
import type { ScriptActivation, ScriptActivationResult, ScriptDraft, ScriptLibrarySnapshot, ScriptPreview,
  ScriptSaveResult, ScriptValidation } from './strategy-script';
import type { OpeningPlan } from './opening-plan';
import type { NamedOrderTarget, UnitRosterView } from './unit-roster';

export type Status = components['schemas']['Status'];
export type Snapshot = components['schemas']['Snapshot'];
export type MatchMap = components['schemas']['MatchMap'];
export type DesktopMatchMap = MatchMap & { preview: ArrayBuffer | null };
export type HudOrder = components['schemas']['HudOrder'];
export type HudOrderReason = components['schemas']['HudFailure']['reason'] | 'input_busy' | 'request_failed';
export type HudOrderResult = OrderResult<HudOrderReason>;
export type Faction = components['schemas']['Faction'];
export type Protocol = components['schemas']['Protocol'];
export type SnapshotReason = components['schemas']['SnapshotUnavailable']['reason'];
export type SoundStatus = components['schemas']['SoundStatus'];
export type SoundSettings = components['schemas']['SoundSettings'];
export type SoundFailure = components['schemas']['SoundFailure']['reason'] | 'request_failed';
export type ProductionOrder = components['schemas']['ProductionOrder'];
export type ProductionReason = components['schemas']['ProductionFailure']['reason'] | 'request_failed';
export type UnitOrder = components['schemas']['UnitOrder'];
export type UnitOrderReason = components['schemas']['UnitOrderFailure']['reason'] | 'input_busy' | 'request_failed';
export type OrderResult<Reason extends string> =
  | { ok: true; receipt: components['schemas']['OrderReceipt'] }
  | { ok: false; reason: Reason | 'request_failed' };
export type ProductionResult = OrderResult<ProductionReason>;
export type UnitOrderResult = OrderResult<UnitOrderReason>;
export type NativeMoveRequest = components['schemas']['NativeUnitMoveRequest'];
export type NativeUnitOrder = components['schemas']['NativeUnitOrder'];
export type NativeAbility = components['schemas']['NativeAbility'];
export type NativeAbilityTarget = components['schemas']['NativeAbilityTarget'];
export type NativeUnitRequest = NativeMoveRequest | NativeUnitOrder;
export type NativeUnitFailure = components['schemas']['InputFailure']['reason']
  | 'request_failed';
export type NativeUnitResult =
  | { ok: true }
  | { ok: false; reason: NativeUnitFailure; clicksSent?: number };

export type Feed =
  | { connection: 'connecting' }
  | { connection: 'disconnected' }
  | {
      connection: 'connected';
      status: Status;
      sound: SoundStatus | null;
      snapshot: Snapshot | null;
      snapshotReason: SnapshotReason | 'temporarily_unavailable' | null;
    };

export interface DesktopApi {
  getFeed(): Promise<Feed>;
  getMatchMap(matchId: string): Promise<DesktopMatchMap | null>;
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
  get: 'ra3:feed:get',
  map: 'ra3:map:get',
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
