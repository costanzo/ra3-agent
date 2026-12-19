import type { ReinforcementScriptStatus, ScriptPlanState } from '../../strategy-script';
import type { ConstructionKind, OpeningStep, WorldPoint } from './construction';
import type { OpeningDecision, ScoutProgress } from './strategy';
import type { InfantryKind } from './world';
import type { TargetPreview } from '../managers/targeting-manager';
import type { OpponentStrategyReport } from '../managers/opponent-strategy-manager';
import type { AttackPlan } from '../managers/attack-manager';

export type AgentMode = 'paused' | 'observe' | 'control';
export type AgentAction = 'move' | 'hold_ground';
export type CommandState = 'sending' | 'submitted' | 'observed' | 'unknown' | 'rejected';

export interface ReinforcementStatus {
  enabled: boolean;
  canEnable: boolean;
  state:
    | ScriptPlanState
    | 'disabled'
    | 'paused'
    | 'waiting_for_opening'
    | 'pending'
    | 'unknown'
    | 'unavailable'
    | 'script_evaluating'
    | 'script_switching';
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

export interface BotStatus {
  manualPlacement?: { kind: ConstructionKind; number: number };
  trace?: import('../../bot/scheduler').Arbitration;
  feedback?: readonly import('../../../../sdk/src').CommandResult[];
  name: string;
  elapsedMs?: number;
  sequence?: number;
  actions: string[];
  skipped: string[];
  logs: string[];
  error?: string;
}

export interface AgentStatus {
  bot?: BotStatus;
  mode: AgentMode;
  matchId: string | null;
  strategy: { id: string; version: number } | null;
  reinforcementScript: ReinforcementScriptStatus | null;
  canObserve: boolean;
  canControl: boolean;
  assault: { active: boolean; canStart: boolean };
  squadSize: number;
  phase: 'waiting' | 'rally' | 'hold' | 'retreat';
  reason:
    | 'disconnected'
    | 'not_in_match'
    | 'waiting_for_snapshot'
    | 'stale'
    | 'no_squad'
    | 'ready'
    | 'running'
    | 'rally'
    | 'holding'
    | 'retreat'
    | 'command_unavailable';
  nextAction: AgentAction | null;
  targetPreview: TargetPreview | null;
  opponents: readonly OpponentStrategyReport[];
  attackPlan: AttackPlan | null;
  command: { action: AgentAction; state: CommandState } | null;
  reinforcement: ReinforcementStatus;
  scouting: ScoutingStatus;
  opening: OpeningStatus;
}
