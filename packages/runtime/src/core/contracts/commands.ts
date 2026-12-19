import type { ScriptRef } from '../../strategy-script';
import type { ConstructionKind, WorldPoint } from './construction';
import type { Soldier } from './world';
import type { MoveOrder, TrainableKind } from '../../../../sdk/src';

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
  action: { type: 'train'; kind: Kind };
  script?: ScriptRef;
  label?: string;
}

export interface ConstructionIntent {
  label?: string;
  matchId: string;
  sequence: number;
  buildingId: string;
  action: { type: 'build'; kind: ConstructionKind } | { type: 'place'; kind: ConstructionKind; position: WorldPoint };
}

export interface ScoutIntent {
  matchId: string;
  sequence: number;
  unitId: string;
  action: MoveOrder;
  reason: 'scout_patrol' | 'scout_return';
}

export interface TaskUnitIntent extends Omit<SquadIntent, 'reason' | 'action'> {
  action: Action | { type: 'set_stance'; stance: NonNullable<Soldier['stance']> }
    | { type: 'set_mode'; alternate: boolean }
    | { type: 'attack'; playerId: number; targetId: string }
    | { type: 'deploy'; position: WorldPoint };
  reason: 'task';
  label: string;
}

export type Intent = SquadIntent | TrainIntent | ConstructionIntent | ScoutIntent | TaskUnitIntent;

export type Submission =
  | { kind: 'submitted'; sequence?: number }
  | { kind: 'busy' | 'rejected' | 'unavailable' | 'unknown'; reason?: string; notSent?: boolean; clicksSent?: number };

export type CommandFailure = 'rejected' | 'unavailable' | 'unknown';
export type SubmitIntent = (intent: Intent) => Promise<Submission> | undefined;
