import type { EvacuationGroup } from './world';
import type {
  Location,
  MaintenanceOrder,
  Structure,
  ProductionItem,
  QueueOrder,
  AbilityOrder,
  AttackOrder,
  MoveOrder,
  ImmediateOrder,
  FormationOrder,
  GroupOrder,
  RallyOrder,
  RouteOrder,
  Stance,
  TrainableKind,
  TrainingCount,
} from '../../../../sdk/src';

export interface TrainIntent {
  matchId: string;
  sequence: number;
  buildingId: string;
  action: { type: 'train'; kind: TrainableKind; count: TrainingCount };
  reserveCredits?: number;
  label: string;
}

export interface ConstructionIntent {
  label: string;
  matchId: string;
  sequence: number;
  buildingId: string;
  action: { type: 'build'; kind: Structure } | { type: 'place'; kind: Structure; position: Location };
}

export interface MaintenanceIntent extends Omit<ConstructionIntent, 'action'> {
  action: MaintenanceOrder | RallyOrder;
}
export interface QueueIntent extends Omit<ConstructionIntent, 'action'> {
  action: QueueOrder & Pick<ProductionItem, 'typeId' | 'state'>;
}
export interface ClearanceIntent extends Omit<ConstructionIntent, 'action'> {
  action: { type: 'upgrade_clearance' };
}

export interface UnitIntent {
  matchId: string;
  sequence: number;
  unitId: string;
  action:
    | MoveOrder
    | ImmediateOrder
    | FormationOrder
    | GroupOrder
    | RouteOrder
    | { type: 'set_stance'; stance: Stance }
    | { type: 'set_mode'; alternate: boolean }
    | ({ type: 'evacuate' } & EvacuationGroup)
    | AbilityOrder
    | AttackOrder
    | { type: 'return_to_base' }
    | { type: 'deploy_core'; typeId: string; buildingTypeId: string; position: Location; playerId: number }
    | { type: 'deploy'; position: Location };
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
  | TrainIntent
  | ConstructionIntent
  | MaintenanceIntent
  | QueueIntent
  | ClearanceIntent
  | UnitIntent;

export type Submission =
  | { kind: 'submitted'; sequence?: number }
  | { kind: 'busy' | 'rejected' | 'unavailable' | 'unknown'; reason?: string; notSent?: boolean };

export type SubmitIntent = (intent: Intent) => Promise<Submission> | undefined;
