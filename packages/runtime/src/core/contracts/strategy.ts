import type { ReinforcementGoalV1, ScriptPlanState } from '../../strategy-script';
import type { BotStatus } from './status';
import type { AttackPreviewPolicy } from '../managers/attack-manager';
import type { ConstructionIntent, Intent, ScoutIntent, SquadIntent, TrainIntent } from './commands';
import type { AgentManager, BuiltinTask, MatchObservations } from './manager';
import type { ConstructionKind, OpeningStep } from './construction';
import type {
  ConstructionYard,
  InfantryKind,
  ObservedBuilding,
  Position,
  Soldier,
  TrainableUnitKind,
  WorldView,
} from './world';

export interface SquadMember {
  id: string;
  home: Position;
  rally: Position;
  missing?: true;
}

export interface SquadDecision {
  phase: 'rally' | 'hold' | 'retreat';
  size: number;
  retreatUntil: number;
  next: SquadIntent | null;
}

export interface SquadPolicy {
  readonly targetPreviewRadius?: number;
  select(world: WorldView, reserved: ReadonlySet<string>): SquadMember[];
  defend?(world: WorldView, reserved: ReadonlySet<string>, yard: ObservedBuilding): SquadMember[];
  reinforce(
    world: WorldView,
    members: readonly SquadMember[],
    reserved: ReadonlySet<string>,
    enabled: boolean,
  ): SquadMember[];
  decide(
    world: WorldView,
    members: readonly SquadMember[],
    retreatUntil: number,
    blocked: ReadonlySet<string>,
    observations?: MatchObservations,
  ): SquadDecision;
}

export type ScoutWithdrawal = 'enemy_contact' | 'low_health';
export type ScoutReturnReason = 'route_complete' | ScoutWithdrawal;
export type ScoutState =
  | 'idle'
  | 'waiting_for_unit'
  | 'patrolling'
  | 'returning'
  | 'unit_unavailable'
  | 'completed'
  | 'stopped'
  | 'manual'
  | 'blocked'
  | 'lost';

export interface ScoutProgress {
  active: boolean;
  state: ScoutState;
  unitName: string | null;
  visited: number;
  waypointCount: number;
  returnReason: ScoutReturnReason | null;
}

export interface ScoutPolicy {
  readonly maxDistanceFromStart: number;
  select(world: WorldView, reserved: ReadonlySet<string>): string | undefined;
  waypoints(origin: Position): readonly Position[];
  withdraw(unit: Soldier, world: WorldView, intel?: MatchObservations['intel']): ScoutWithdrawal | null;
}

export type ReinforcementPlan<Kind extends TrainableUnitKind = InfantryKind> =
  | { state: 'ready'; intent: TrainIntent<Kind> }
  | { state: Exclude<ScriptPlanState, 'ready'> };

export type ProductionPlanner = (world: WorldView, excluded: ReadonlySet<string>) => ReinforcementPlan;

export type OpeningStop = 'manual' | 'rejected' | 'unavailable' | 'unknown';
type OpeningPhase =
  | 'waiting_for_snapshot'
  | 'waiting_for_yard'
  | 'waiting_for_funds'
  | 'waiting_for_queue'
  | 'building'
  | 'ready_to_build'
  | 'ready_to_place'
  | 'complete';

export interface OpeningDecision {
  state: OpeningPhase | OpeningStop;
  kind: ConstructionKind | null;
  intent?: ConstructionIntent;
}

export interface IntentCandidates {
  readonly [task: string]: Intent | undefined;
  readonly squad?: SquadIntent;
  readonly scout?: ScoutIntent;
  readonly construction?: ConstructionIntent;
  readonly reinforcement?: TrainIntent<InfantryKind>;
}

export interface StrategyPolicies {
  readonly bot?: BotStatus;
  readonly opening?: readonly OpeningStep[];
  readonly openingPriority?: (
    world: WorldView,
    remaining: readonly OpeningStep[],
    observations: MatchObservations,
    yard: ConstructionYard,
  ) => ConstructionKind | undefined;
  readonly saveOpeningFunds?: (kind: ConstructionKind, observations: MatchObservations) => boolean;
  readonly production?: ProductionPlanner;
  readonly productionGoal?: ReinforcementGoalV1;
  readonly squad?: SquadPolicy;
  readonly scout?: ScoutPolicy;
  readonly attackPreview?: AttackPreviewPolicy;
  /** Managers update in order. Each instance belongs to this match. */
  readonly managers?: readonly (BuiltinTask | AgentManager)[];
  actionOrder?(
    candidates: IntentCandidates,
    phase: SquadDecision['phase'],
    observations: MatchObservations,
  ): readonly string[];
  /** Select from a complete frame, including any asynchronous candidates. */
  chooseAction?(candidates: IntentCandidates, squadPhase: SquadDecision['phase']): string | undefined;
}

export interface StrategyProfile {
  readonly id: string;
  readonly version: number;
  create(matchId: string): StrategyPolicies;
}
