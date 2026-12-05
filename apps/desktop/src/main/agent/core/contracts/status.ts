import type { ConstructionKind, OpeningStep, WorldPoint } from './construction';
import type { OpeningDecision, ScoutProgress } from './strategy';
import type { InfantryKind } from './world';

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
  steps: readonly OpeningStep[];
  state: OpeningDecision['state'] | 'idle' | 'paused';
  kind: ConstructionKind | null;
  command: { action: 'build' | 'place'; state: CommandState } | null;
}

export interface AgentStatus {
  mode: AgentMode;
  matchId: string | null;
  strategy: { id: string; version: number } | null;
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
