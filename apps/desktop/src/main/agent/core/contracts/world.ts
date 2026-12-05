import type { ConstructionKind, WorldPoint } from './construction';

export type Direction = 'up' | 'down' | 'left' | 'right';
export type Position = Readonly<{ x: number; y: number }>;
export type Health = Readonly<{ current: number; max: number }>;
export type InfantryKind = 'peacekeeper' | 'javelin';

export interface Soldier {
  readonly id: string;
  readonly name?: string;
  readonly position: Position;
  readonly health?: Health;
  readonly stance?: 'aggressive' | 'guard' | 'hold_ground' | 'hold_fire';
}

export interface WorldView {
  readonly matchId: string;
  readonly sequence: number;
  readonly capturedAt: number;
  readonly soldiers: ReadonlyMap<string, Soldier>;
  readonly dedicatedScouts?: ReadonlyMap<string, Soldier>;
  readonly infantryRoster?: ReadonlySet<string>;
  readonly visibleEnemies: readonly { readonly position: Position; readonly health?: Health }[];
  readonly production?: ProductionView;
  readonly construction?: ConstructionView;
}

export function controllableUnit(world: WorldView, id: string): Soldier | undefined {
  return world.soldiers.get(id) ?? world.dedicatedScouts?.get(id);
}

export interface Producer {
  readonly id: string;
  readonly options: ReadonlyMap<InfantryKind, number>;
  readonly queue: readonly (InfantryKind | null)[] | null;
}

export interface ProductionView {
  readonly credits: number | null;
  readonly remainingQueueCost: number;
  readonly complete: boolean;
  readonly infantry: Readonly<Record<InfantryKind, number>>;
  readonly producers: ReadonlyMap<string, Producer>;
}

export interface ConstructionYard {
  readonly id: string;
  readonly position: WorldPoint;
  readonly costs: ReadonlyMap<ConstructionKind, number>;
  readonly queue: readonly { readonly kind: ConstructionKind | null; readonly ready: boolean }[];
}

export interface ConstructionView {
  readonly complete: boolean;
  readonly yards: ReadonlyMap<string, ConstructionYard>;
  readonly owned: readonly { readonly kind: ConstructionKind; readonly position: WorldPoint }[];
}

export type Frame =
  | { matchId: string; world: WorldView; canControl: boolean; canTrain: boolean; canBuild: boolean }
  | {
      matchId: string | null;
      world: null;
      reason: 'disconnected' | 'not_in_match' | 'waiting_for_snapshot' | 'stale';
    };
