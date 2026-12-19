import type { BotContext, Point, TrainableKind } from './index';
import type { ActionManager } from './action-manager';
import type { WorldChanges } from './events';
import { nextStep, type PathLimit } from './navigation';
import type { World } from './world';
import { mapBounds, terrainAt, type Terrain } from './terrain';
import { TerrainPathfinder } from './terrain-pathfinder';
import { resourceView } from './resources';
import { budget } from './economy';
import { productionCount } from './production';
import type { SquadManager } from './squads';

type HookResult = void | Promise<void>;

export interface Manager {
  readonly id: string;
  readonly requires?: readonly string[];
  onStart?(context: BotContext): HookResult;
  onFrame?(world: World, changes: WorldChanges): HookResult;
  onEnd?(): HookResult;
}

abstract class WorldQuery {
  private current?: World;

  onFrame(world: World) {
    this.current = world;
  }

  protected get world() {
    if (!this.current) throw new Error('查询需要当前帧，请在 Manager 更新后使用');
    return this.current;
  }
}

export class UnitManager extends WorldQuery {
  readonly id = 'unit';
  get units() {
    return this.world.self.units;
  }
  get available() {
    return this.units.available;
  }
}

export class BuildingManager extends WorldQuery {
  readonly id = 'building';
  get buildings() {
    return this.world.self.buildings;
  }
  get mainBase() {
    return this.world.self.mainBase;
  }
}

export class EconomyManager extends WorldQuery {
  readonly id = 'economy';
  get economy() {
    return this.world.self.economy;
  }
  budget(reserved = 0) {
    return budget(this.economy, reserved);
  }
  get powerMargin() {
    const power = this.economy.power;
    return power ? power.generated - power.consumed : undefined;
  }
}

export class ProductionManager extends WorldQuery {
  readonly id = 'production';
  get production() {
    return this.world.self.production;
  }
  count(kind: TrainableKind) {
    const { economy, units, production } = this.world.self;
    return productionCount({ economy, producers: production.producers, observedUnits: units.items, units: [] }, kind);
  }
  get idleProducers() {
    return this.production.producers.filter(p => p.available && p.queue?.length === 0);
  }
}

export class MapManager extends WorldQuery {
  readonly id = 'map';
  get terrain() {
    return this.world.map.terrain;
  }
  get bounds() {
    return mapBounds(this.world.map);
  }
  at(point: Point) {
    return terrainAt(this.world.map, point);
  }
  get navigationGrid() {
    return this.world.map.navigationGrid;
  }
  get neutralBuildings() {
    return this.world.neutral.buildings;
  }
}

export class ResourceManager extends WorldQuery {
  readonly id = 'resource';
  readonly requires = ['map', 'building'];
  get resources() {
    const { self, allies, enemies, neutral, map } = this.world;
    return resourceView({
      ...map,
      enemies: enemies.units.items,
      buildings: [...self.buildings, ...allies.buildings, ...enemies.buildings, ...neutral.buildings],
    });
  }
  expansions(from: Point) {
    return this.resources.expansions(from);
  }
}

export class PathManager implements Manager {
  readonly id = 'path';
  readonly requires = ['map'];
  private terrainPath?: { terrain: Terrain; finder: TerrainPathfinder };

  constructor(private readonly map: () => MapManager) {}
  nextStep(from: Point, target: Point, limit?: PathLimit) {
    return nextStep(from, target, this.map().navigationGrid, limit);
  }

  /** Ground movement using the navigation grid, or a route estimated from static terrain. */
  nextGroundStep(from: Point, target: Point, limit?: PathLimit) {
    const { navigationGrid, terrain } = this.map();
    if (navigationGrid || !terrain) return nextStep(from, target, navigationGrid, limit);
    if (terrain !== this.terrainPath?.terrain) {
      this.terrainPath = { terrain, finder: new TerrainPathfinder(terrain) };
    }
    return this.terrainPath.finder.nextStep(from, target, limit);
  }
}

export class EnemyManager extends WorldQuery {
  readonly id = 'enemy';
  get units() {
    return this.world.enemies.units;
  }
  get buildings() {
    return this.world.enemies.buildings;
  }
  nearby(point: Point, radius: number) {
    return this.units.withinDistance(point, radius);
  }
}

export interface DefaultManagers {
  action: ActionManager;
  unit: UnitManager;
  building: BuildingManager;
  economy: EconomyManager;
  production: ProductionManager;
  map: MapManager;
  resource: ResourceManager;
  path: PathManager;
  enemy: EnemyManager;
  squad: SquadManager;
}

export interface ManagerRegistry {
  register(manager: Manager): void;
  replace(manager: DefaultManagers[keyof DefaultManagers]): void;
  get<K extends keyof DefaultManagers>(id: K): DefaultManagers[K];
  get(id: string): Manager;
}
