import type { InfantryKind } from './main/agent/world';
import type { ScoutProgress } from './main/agent/scout';
import type { OpeningDecision } from './main/agent/opening';
import type { OpeningKind, WorldPoint } from './opening-plan';

export type AgentMode = 'paused' | 'observe' | 'control';
export type AgentAction = 'move' | 'hold_ground';
export type CommandState = 'sending' | 'submitted' | 'observed' | 'unknown' | 'rejected';

export interface ReinforcementStatus {
  enabled: boolean;
  canEnable: boolean;
  state: 'disabled' | 'paused' | 'ready' | 'target_met' | 'insufficient_funds' | 'waiting_for_queue'
    | 'no_producer' | 'data_unavailable' | 'waiting_for_opening' | 'pending' | 'unknown' | 'unavailable';
  next: InfantryKind | null;
  command: { unit: InfantryKind; state: CommandState } | null;
}

export interface ScoutingStatus extends Omit<ScoutProgress, 'state'> {
  state: ScoutProgress['state'] | 'paused';
  canStart: boolean;
}

export interface OpeningStatus {
  canConfigure: boolean;
  configured: boolean;
  yards: readonly { id: string; position: WorldPoint }[];
  state: OpeningDecision['state'] | 'idle' | 'paused';
  kind: OpeningKind | null;
  command: { action: 'build' | 'place'; state: CommandState } | null;
}

export interface AgentStatus {
  mode: AgentMode;
  matchId: string | null;
  canObserve: boolean;
  canControl: boolean;
  squadSize: number;
  phase: 'waiting' | 'rally' | 'hold' | 'retreat';
  reason: 'disconnected' | 'not_in_match' | 'waiting_for_snapshot' | 'stale'
    | 'no_squad' | 'ready' | 'rally' | 'holding' | 'retreat' | 'command_unavailable';
  nextAction: AgentAction | null;
  command: { action: AgentAction; state: CommandState } | null;
  reinforcement: ReinforcementStatus;
  scouting: ScoutingStatus;
  opening: OpeningStatus;
}

export const agentChannels = {
  get: 'ra3:agent:get',
  changed: 'ra3:agent:changed',
  mode: 'ra3:agent:mode',
  reinforcement: 'ra3:agent:reinforcement',
  scouting: 'ra3:agent:scouting',
  opening: 'ra3:agent:opening',
} as const;
