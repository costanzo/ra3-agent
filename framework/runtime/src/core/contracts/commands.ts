import type { ConstructionKind, WorldPoint } from './construction';
import type { EvacuationGroup, Soldier } from './world';
import type {
  MaintenanceOrder,
  ProductionItem,
  QueueOrder,
  AbilityOrder,
  AttackOrder,
  MoveOrder,
  TrainableKind,
  TrainingCount,
} from '../../../../sdk/src';

export type Action = MoveOrder | { type: 'hold_ground' };

export interface SquadIntent {
  matchId: string;
  sequence: number;
  unitId: string;
  action: Action;
  reason: 'rally' | 'holding' | 'retreat';
}

export interface TrainIntent<Kind extends TrainableKind = TrainableKind> {
  matchId: string;
  sequence: number;
  buildingId: string;
  action: { type: 'train'; kind: Kind; count?: TrainingCount };
  reserveCredits?: number;
  label?: string;
}

export interface ConstructionIntent {
  label?: string;
  matchId: string;
  sequence: number;
  buildingId: string;
  action: { type: 'build'; kind: ConstructionKind } | { type: 'place'; kind: ConstructionKind; position: WorldPoint };
}

export interface MaintenanceIntent extends Omit<ConstructionIntent, 'action'> {
  action: MaintenanceOrder;
}
export interface QueueIntent extends Omit<ConstructionIntent, 'action'> {
  action: QueueOrder & Pick<ProductionItem, 'typeId' | 'state'>;
}
export interface ClearanceIntent extends Omit<ConstructionIntent, 'action'> {
  action: { type: 'upgrade_clearance' };
}

export interface ScoutIntent {
  matchId: string;
  sequence: number;
  unitId: string;
  action: MoveOrder;
  reason: 'scout_patrol' | 'scout_return';
}

export interface TaskUnitIntent extends Omit<SquadIntent, 'reason' | 'action'> {
  action:
    | Action
    | { type: 'set_stance'; stance: NonNullable<Soldier['stance']> }
    | { type: 'set_mode'; alternate: boolean }
    | ({ type: 'evacuate' } & EvacuationGroup)
    | AbilityOrder
    | AttackOrder
    | { type: 'return_to_base' }
    | { type: 'deploy_core'; typeId: string; buildingTypeId: string; position: WorldPoint; playerId: number }
    | { type: 'deploy'; position: WorldPoint };
  reason: 'task';
  label: string;
}

export interface ProtocolIntent {
  matchId: string;
  sequence: number;
  protocolId: number;
  action: { type: 'select_protocol' | 'activate_protocol' };
  label: string;
}

export type Intent =
  | ProtocolIntent
  | SquadIntent
  | TrainIntent
  | ConstructionIntent
  | MaintenanceIntent
  | QueueIntent
  | ClearanceIntent
  | ScoutIntent
  | TaskUnitIntent;

export type Submission =
  | { kind: 'submitted'; sequence?: number }
  | { kind: 'busy' | 'rejected' | 'unavailable' | 'unknown'; reason?: string; notSent?: boolean };

export type CommandFailure = 'rejected' | 'unavailable' | 'unknown';
export type SubmitIntent = (intent: Intent) => Promise<Submission> | undefined;
