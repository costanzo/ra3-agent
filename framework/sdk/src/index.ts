import { measure } from './debug';
import { catalogVersion } from './catalog';
import type { Structure, TrainableKind } from './generated/catalog';
import type { ProtocolView } from './protocols';
export {
  alliedProtocols,
  protocolName,
  protocolDetails,
  canSelectProtocol,
  selectProtocol,
  canActivateProtocol,
  activateProtocol,
  type ProtocolView,
  type SelectedProtocol,
} from './protocols';
export { draw, measure, type Drawing, type Timing } from './debug';
import type { WorldEvent, GameEnd } from './events';
import type { Task } from './action-manager';
import type { TrainingCount } from './economy';
import type { ProductionItem, QueueOrder } from './production-queue';
import type { ProductionOption } from './technology';
export type { ProductionOption, ProductionRequirements } from './technology';
export type { ProductionItem, QueueOrder } from './production-queue';
import type { ManagerRegistry } from './managers';
import type { World } from './world';
import type { Evacuation } from './evacuation';
export { coreFor, deployCore } from './deployment';
export { evacuate, type Evacuation } from './evacuation';

export const apiVersion = 2;
export type UnitKind = 'peacekeeper' | 'javelin' | 'attack_dog';
export type VehicleKind = 'riptide' | 'ifv' | 'guardian';
export type { Structure, TrainableKind, UnitTemplate } from './generated/catalog';
export * from './unit-profile';
export * from './unit-combat';
export {
  catalog,
  catalogVersion,
  type CatalogData,
  type CatalogVersion,
  type UnitDefinition,
  type BuildingDefinition,
  gameCatalog,
  gameObject,
  unitProfile,
  isTrainableKind,
  isStructure,
  type GameObjectDefinition,
  type WeaponDefinition,
  type ProtocolDefinition,
  type AbilityDefinition,
  type AbilityTargetKind,
} from './catalog';
export type Point = Readonly<{ x: number; y: number }>;
export type MoveMode = 'attack' | 'assault' | 'force' | 'reverse';
export type MoveOrder = { type: 'move'; target: Point; mode?: MoveMode };
export type FormationOrder = { type: 'formation'; members: string[]; target: Point; angle: number; columns: number };
export type ImmediateOrder = { type: 'stop' } | { type: 'scatter' };
export type RallyOrder = { type: 'rally'; target: Point };
export type RouteStep = (MoveOrder | AttackOrder) & { unitId: string };
export type RouteOrder = { type: 'route'; mode: 'waypoints' | 'patrol' | 'plan'; steps: RouteStep[] };
export interface Movement {
  readonly mode?: MoveMode;
  readonly target: Point;
  readonly state: 'submitted' | 'moving' | 'arrived' | 'stuck' | 'interrupted' | 'failed';
}
export type Location = Point & { readonly z: number };
export type Health = Readonly<{ current: number; max: number }>;
export type Stance = 'guard' | 'aggressive' | 'hold_ground' | 'hold_fire';

export interface WeaponState {
  /** Number of promotions. Omitted when the native rank is unavailable. */
  readonly veterancy?: 0 | 1 | 2 | 3;
  /** True while the native shrink ray effect is active. */
  readonly shrunk?: boolean;
  /** The game's NO_ATTACK flag disables this object's own weapons. */
  readonly noAttack?: boolean;
  /** Observed weapon, form or deployment mode. This grants no control. */
  readonly weaponMode?: string;
}

/** Unit observations can be missing in older recordings or during a visibility update. */
export interface UnitState extends WeaponState {
  /** Template faction, independent of the current owner. */
  readonly faction?: 'allies' | 'soviet' | 'japan';
  /** Body orientation in world-space radians, independent of movement and turret aim. */
  readonly facing?: number;
  /** Current OVER_WATER flag. This can also be true while flying. */
  readonly overWater?: boolean;
  /** SUBMERGED flag on submarine templates, independent of form and ability mode. */
  readonly submerged?: boolean;
  /** Air target classification, including airborne forms and Burst Drones. */
  readonly airborne?: boolean;
}

/** Native snapshots include height. A synthetic or historical point can be 2D. */
export type UnitPosition = Point & { readonly z?: number };

export interface Unit extends UnitState {
  readonly id: string;
  readonly kind: UnitKind;
  readonly position: UnitPosition;
  readonly movement?: Movement;
  readonly health?: Health;
  readonly stance?: Stance;
  /** Native weapon toggle. Absent if the unit does not advertise a switchable mode. */
  readonly alternateMode?: boolean;
  /** Native attack orders require support from this specific actor. */
  readonly directAttack?: boolean;
  /** False while manually controlled or waiting for command confirmation. */
  readonly available: boolean;
}

/** Separate from infantry so existing ground squads never take over vehicles. */
export interface Vehicle extends Omit<Unit, 'kind'> {
  readonly kind: VehicleKind;
  readonly health: Health;
  readonly directAttack: boolean;
}

/** Kept out of infantry formations and ground navigation. No ammunition reading is available. */
export interface Aircraft extends UnitState {
  readonly id: string;
  readonly kind: 'vindicator';
  readonly position: Location;
  readonly health: Health;
  readonly available: boolean;
  readonly directAttack: boolean;
  readonly canReturn: boolean;
}

/** Controls advertised on a live, local, uncontained actor. */
export interface Actor extends UnitState {
  readonly id: string;
  readonly typeId: string;
  readonly directAttack?: boolean;
  readonly position: Location;
  readonly health: Health;
  readonly stance?: Stance;
  readonly alternateMode?: boolean;
  readonly deploying?: boolean;
  readonly abilities: readonly import('./catalog').AbilityDefinition[];
  readonly available: boolean;
  readonly movement?: Movement;
}
export type AbilityTarget =
  | { type: 'none' }
  | ({ type: 'position' } & Location)
  | { type: 'unit'; playerId: number; targetId: string };
export interface AbilityOrder {
  type: 'use_ability';
  abilityId: string;
  target: AbilityTarget;
}
export type MaintenanceOrder = { type: 'repair'; enabled: boolean } | { type: 'sell' };
export interface BuildingControl {
  readonly id: string;
  readonly typeId: string;
  readonly canSell: boolean;
  readonly repairing?: boolean;
  readonly available: boolean;
}

export interface Contact extends WeaponState {
  readonly id?: string;
  readonly playerId?: number;
  readonly typeId?: string;
  readonly position: Point;
  readonly health?: Health;
}

/** A classification never implies the observing unit can attack this contact. */
export interface UnitContact extends Contact, UnitState {
  readonly position: UnitPosition;
  readonly targetKind?: 'infantry' | 'vehicle' | 'aircraft';
  readonly targetable?: boolean;
}

/** Totals refer to captured objects, not necessarily the number of detail rows. */
export interface PlayerInfo {
  readonly id: number;
  readonly unitCount?: number;
  readonly buildingCount?: number;
  readonly unitsComplete?: boolean;
  /** Complete local identity list when the native detail rows were truncated. Does not confer control. */
  readonly unitIdentities?: readonly { readonly id: string; readonly typeId: string }[];
  readonly buildingsComplete?: boolean;
}

export interface Roster {
  readonly self: PlayerInfo;
  /** null means unavailable, [] means a known empty roster. Enemy totals are private. */
  readonly allies: readonly PlayerInfo[] | null;
  readonly enemies: readonly Pick<PlayerInfo, 'id'>[] | null;
  readonly neutralBuildingCount?: number;
  readonly neutralBuildingsComplete?: boolean;
}

export interface Producer {
  readonly id: string;
  readonly available: boolean;
  readonly disabledReasons?: Readonly<Partial<Record<TrainableKind, string>>>;
  readonly costs: Readonly<Partial<Record<TrainableKind, number>>>;
  readonly queue: readonly (TrainableKind | null)[] | null;
}

export interface Yard {
  readonly id: string;
  readonly clearance?: 'available' | 'researching' | 'unlocked';
  readonly position?: Location;
  readonly disabled?: readonly Structure[];
  readonly disabledReasons?: Readonly<Partial<Record<Structure, string>>>;
  readonly available: boolean;
  readonly costs: Readonly<Partial<Record<Structure, number>>>;
  readonly queue: readonly { readonly kind: Structure | null; readonly ready: boolean }[];
}

export interface Snapshot extends ProtocolView {
  readonly terrain?: import('./terrain').Terrain;
  readonly source?: 'demo' | 'native';
  readonly matchId: string;
  readonly sequence: number;
  readonly capturedAt: number;
  readonly mode: 'observe' | 'control';
  readonly roster?: Roster;
  readonly capabilities: Readonly<{
    canControl: boolean;
    canTrain: boolean;
    canBuild: boolean;
    directAttack?: boolean;
    directBuildingAttack?: boolean;
    moveTo?: boolean;
  }>;
  /** Local MCVs advertising the deploy ability in this snapshot. */
  readonly deployment?: readonly { readonly id: string; readonly position: Location; readonly available: boolean }[];
  /** Explicit manual takeovers, separate from temporarily unavailable units. */
  readonly manualUnits?: readonly string[];
  /** Native unload groups, including passengers with no ordinary control handle. */
  readonly evacuations?: readonly Evacuation[];
  /** Recognized local infantry and dogs with action handles. */
  readonly units: readonly Unit[];
  readonly actors?: readonly Actor[];
  readonly maintenance?: readonly BuildingControl[];
  readonly vehicles?: readonly Vehicle[];
  readonly aircraft?: readonly Aircraft[];
  readonly observedUnits: readonly (UnitContact & {
    ownership: 'local' | 'ally' | 'enemy';
    contained: boolean;
    /** Only present when the source identifies how the unit is contained. */
    readonly containment?: 'transported' | 'garrisoned';
    /** Explicit link to a local Unit. Observation IDs can differ from action handles. */
    readonly controlId?: string;
    /** Set only when the source identifies this object as a completed training job. */
    readonly produced?: true;
    /** Local unit is already unpacking. It may no longer have an action handle. */
    readonly deploying?: boolean;
  })[];
  readonly enemies: readonly UnitContact[];
  readonly buildings: readonly (Contact & {
    ownership: 'local' | 'ally' | 'enemy' | 'neutral';
    /** Local structure is active and has finished unpacking. Omitted when unknown. Does not grant control. */
    readonly structureReady?: boolean;
    /** Local queue in production order. [] is idle, null is unreadable, omitted means unavailable. */
    readonly productionQueue?: readonly ProductionItem[] | null;
    /** Products advertised by this local building, including currently locked ones. */
    readonly productionOptions?: readonly ProductionOption[];
    constructionYard: boolean;
  })[];
  readonly producers: readonly Producer[];
  readonly yards: readonly Yard[];
  readonly constructionComplete?: boolean;
  readonly structures: readonly { readonly kind: Structure; readonly position: Location }[];
  readonly economy: import('./economy').Funds;
}

/** Use the visible enemy's id and playerId. */
export type AttackOrder = { type: 'attack'; playerId: number; targetId: string; targetType: 'unit' | 'building' };
export type GroupCommand =
  | { type: 'move'; target: Point; mode?: 'attack' }
  | AttackOrder
  | ImmediateOrder
  | { type: 'set_stance'; stance: Stance };
/** A single command for the leader and 1–31 additional actors. */
export type GroupOrder = { type: 'group'; members: string[]; order: GroupCommand };

export type Action = { readonly task?: Task } & (
  | (QueueOrder & { buildingId: string })
  | (MaintenanceOrder & { buildingId: string })
  | (AbilityOrder & { unitId: string })
  | (MoveOrder & { unitId: string })
  | ((ImmediateOrder | FormationOrder | RouteOrder | GroupOrder) & { unitId: string })
  | (RallyOrder & { buildingId: string })
  | { type: 'evacuate'; unitId: string }
  | { type: 'set_stance'; unitId: string; stance: Stance }
  | { type: 'set_mode'; unitId: string; alternate: boolean }
  | (AttackOrder & { unitId: string })
  | { type: 'deploy_core'; unitId: string }
  | { type: 'deploy'; unitId: string }
  | { type: 'select_protocol'; protocolId: number }
  | { type: 'activate_protocol'; protocolId: number }
  | { type: 'return_to_base'; unitId: string }
  | { type: 'train'; buildingId: string; kind: TrainableKind; count: TrainingCount }
  | { type: 'upgrade_clearance'; buildingId: string }
  | { type: 'build' | 'place'; buildingId: string; kind: Structure; position: Location; autoSite?: boolean }
);

export interface CommandResult {
  readonly id: string;
  readonly sequence?: number;
  readonly retryable?: boolean;
  readonly action: Action;
  /** Native attacks end at submitted. The snapshot cannot attribute damage to the attacker. */
  readonly status: 'skipped' | 'submitted' | 'confirmed' | 'rejected' | 'unknown';
  readonly reason?: string;
}

export type Decision = Action | readonly Action[] | void;
type MaybeAsync<T> = T | Promise<T>;

export interface Behavior {
  onStep(snapshot: Snapshot): MaybeAsync<Decision>;
  onCommandResult?(result: CommandResult): MaybeAsync<void>;
}

export interface BotContext {
  readonly matchId: string;
  log(message: string): void;
}

/** Export a default Bot subclass. Every match gets a fresh instance. */
export abstract class Bot implements Behavior {
  static readonly apiVersion = apiVersion;
  static readonly catalogVersion = catalogVersion;
  configureManagers?(managers: ManagerRegistry): MaybeAsync<void>;
  onStart?(context: BotContext): MaybeAsync<void>;
  onEvent?(event: WorldEvent, world: World): MaybeAsync<void>;
  abstract onStep(snapshot: Snapshot): MaybeAsync<Decision>;
  onCommandResult?(result: CommandResult): MaybeAsync<void>;
  onGameEnd?(end: GameEnd): MaybeAsync<void>;
  onEnd?(): MaybeAsync<void>;
}

/** Earlier behaviors have priority. The host validates every proposal. */
export function compose(...behaviors: Behavior[]): Behavior {
  return {
    async onStep(snapshot) {
      const actions: Action[] = [];
      for (const [index, behavior] of behaviors.entries()) {
        const result = await measure(snapshot, 'compose ' + (index + 1), () => behavior.onStep(snapshot));
        if (result) actions.push(...('type' in result ? [result] : result));
      }
      return actions;
    },
    async onCommandResult(result) {
      for (const behavior of behaviors) await behavior.onCommandResult?.(result);
    },
  };
}

export function nearby<T extends { position: Point }>(items: readonly T[], center: Point, radius: number): T[] {
  return items.filter(item => Math.hypot(item.position.x - center.x, item.position.y - center.y) <= radius);
}

export * from './behaviors';
export * from './world';
export * from './terrain';
export { resourceView, refinerySite } from './resources';
export * from './placement';
export * from './build-order';
export * from './economy';
export * from './production';
export * from './events';
export * from './managers';
export * from './action-manager';
export * from './unit-actions';
export { weaponLoadout } from './catalog';
export type * from './weapon-catalog';
export * from './weapons';
export * from './squads';
export * from './groups';
export * from './squad-strategy';
export { Collection } from './collection';
export type { PathStep, PathLimit } from './navigation';
export { nextStep } from './terrain-pathfinder';
