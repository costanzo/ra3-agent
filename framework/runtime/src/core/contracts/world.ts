import type {
  Actor,
  Location,
  Structure,
  UnitContact,
  BuildingControl,
  ProductionItem,
  ProductionOption,
  Evacuation,
  Aircraft,
  Vehicle,
  WeaponState,
  Yard,
  Movement,
  Roster,
  Terrain,
  TrainableKind,
  ProtocolView,
  Unit,
  GameEnd,
  Point,
  Health,
} from '../../../../sdk/src';

export type InfantryKind = 'peacekeeper' | 'javelin';
export type Faction = 'allies' | 'soviet' | 'japan';
export type Ownership = 'local' | 'ally' | 'enemy';

export interface NavigationGrid {
  readonly originX: number;
  readonly originY: number;
  readonly rows: readonly string[];
}

export interface ObservedUnit extends UnitContact {
  readonly produced?: true;
  readonly deploying?: boolean;
  readonly controlId?: string;
  readonly playerId: number;
  readonly ownership: Ownership;
  readonly typeId: string;
  readonly faction?: Faction;
  readonly contained: boolean;
  readonly containment?: 'transported' | 'garrisoned';
}

export interface VisibleEnemy extends UnitContact {
  readonly faction?: Faction;
}

export interface ObservedBuilding extends WeaponState {
  readonly productionOptions?: readonly ProductionOption[];
  readonly productionQueue?: readonly ProductionItem[] | null;
  readonly health?: Health;
  readonly id?: string;
  readonly playerId?: number;
  readonly ownership: Ownership | 'neutral';
  readonly typeId: string;
  readonly position: Point;
  readonly constructionYard: boolean;
}

export type Soldier = Omit<Unit, 'available' | 'movement'> & { readonly name?: string };

export interface WorldView extends ProtocolView {
  readonly evacuations?: readonly EvacuationGroup[];
  readonly movements?: ReadonlyMap<string, Movement>;
  readonly terrain?: Terrain;
  readonly source?: 'demo' | 'native';
  readonly roster?: Roster;
  readonly matchId: string;
  readonly sequence: number;
  readonly capturedAt: number;
  readonly soldiers: ReadonlyMap<string, Soldier>;
  readonly actors?: ReadonlyMap<string, Omit<Actor, 'available'> & { kind?: never }>;
  readonly maintenance?: ReadonlyMap<string, Omit<BuildingControl, 'available'>>;
  readonly vehicles?: ReadonlyMap<string, Omit<Vehicle, 'available'>>;
  readonly aircraft?: ReadonlyMap<string, Omit<Aircraft, 'available'>>;
  readonly deployment?: ReadonlyMap<string, Location>;
  readonly visibleEnemies: readonly VisibleEnemy[];
  readonly observedUnits?: readonly ObservedUnit[];
  readonly buildings?: readonly ObservedBuilding[];
  readonly navigationGrid?: NavigationGrid;
  readonly power?: Readonly<{ generated: number; consumed: number }>;
  readonly production?: ProductionView;
  readonly construction?: ConstructionView;
}

export type EvacuationGroup = Omit<Evacuation, 'available'>;

export function controllableUnit(world: WorldView, id: string) {
  return world.soldiers.get(id) ?? world.vehicles?.get(id) ?? world.actors?.get(id);
}

export interface Producer {
  readonly id: string;
  readonly options: ReadonlyMap<TrainableKind, number>;
  readonly disabled?: ReadonlyMap<TrainableKind, string>;
  readonly queue: readonly (TrainableKind | null)[] | null;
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
  readonly clearance?: Yard['clearance'];
  readonly position: Location;
  readonly costs: ReadonlyMap<Structure, number>;
  readonly disabled?: ReadonlySet<Structure>;
  readonly disabledReasons?: ReadonlyMap<Structure, string>;
  readonly queue: readonly { readonly kind: Structure | null; readonly ready: boolean }[];
}

export interface ConstructionView {
  readonly complete: boolean;
  readonly yards: ReadonlyMap<string, ConstructionYard>;
  readonly owned: readonly { readonly kind: Structure; readonly position: Location }[];
}

export type MatchInterruption = 'waiting_for_game' | 'unknown' | 'missing_match_id';

export type Frame =
  | {
      matchId: string;
      world: WorldView;
      canControl: boolean;
      canTrain: boolean;
      canBuild: boolean;
      directAttack?: boolean;
      directBuildingAttack?: boolean;
    }
  | {
      matchId: string | null;
      world: null;
      reason: 'disconnected' | 'not_in_match' | 'waiting_for_snapshot' | 'stale';
      /** The process or observation was lost without a normal game phase transition. */
      interruption?: MatchInterruption;
    };

export type ReadyFrame = Extract<Frame, { world: WorldView }>;

export type SessionBoundary =
  | { type: 'match_end'; reason: NonNullable<GameEnd['reason']> }
  | { type: 'match_interrupted'; reason: MatchInterruption };

/** All hosted actions share the same readiness check, including a lone garrison. */
export function hasBotControls(frame: ReadyFrame) {
  return (
    frame.canControl ||
    frame.canTrain ||
    frame.canBuild ||
    !!frame.world.deployment?.size ||
    !!frame.world.maintenance?.size ||
    !!frame.world.evacuations?.length ||
    !!frame.world.selectableProtocols?.length ||
    !!frame.world.activatableProtocols?.length
  );
}
