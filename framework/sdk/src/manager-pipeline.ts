import type { BotContext } from './index';
import { ActionManager } from './action-manager';
import { SquadManager } from './squads';
import { GroupManager } from './groups';
import type { WorldChanges } from './events';
import type { World } from './world';
import {
  BuildingManager,
  EconomyManager,
  EnemyManager,
  MapManager,
  PathManager,
  ProductionManager,
  UnitManager,
  ResourceManager,
  type DefaultManagers,
  type Manager,
  type ManagerRegistry,
} from './managers';

/** One isolated graph per worker. No access to the host's command executor. */
export class ManagerPipeline implements ManagerRegistry {
  private readonly entries = new Map<string, Manager>();
  private readonly started: Manager[] = [];
  private readonly disabled = new Set<string>();
  private context?: BotContext;
  private ended = false;

  constructor() {
    for (const entry of [
      new ActionManager(),
      new UnitManager(),
      new BuildingManager(),
      new EconomyManager(),
      new ProductionManager(),
      new MapManager(),
      new ResourceManager(),
      new PathManager(() => this.get('map')),
      new EnemyManager(),
      new SquadManager(),
      new GroupManager(),
    ])
      this.register(entry);
  }

  register(manager: Manager) {
    if (this.context || this.ended) throw new Error('只能在 configureManagers 注册 Manager');
    if (!manager.id?.trim() || this.entries.has(manager.id)) throw new Error('Manager 名称为空或重复 ' + manager.id);
    this.entries.set(manager.id, manager);
  }

  replace(manager: DefaultManagers[keyof DefaultManagers]) {
    if (this.context || this.ended) throw new Error('只能在 configureManagers 替换 Manager');
    if (!this.entries.has(manager.id)) throw new Error('未注册的 Manager ' + manager.id);
    this.entries.set(manager.id, manager);
  }

  get<K extends keyof DefaultManagers>(id: K): DefaultManagers[K];
  get(id: string): Manager;
  get(id: string): Manager {
    const entry = this.entries.get(id);
    if (!entry || this.disabled.has(id) || this.ended) throw new Error('Manager 不可用 ' + id);
    return entry;
  }

  get squadMemberships() {
    return this.disabled.has('squad') || this.ended ? [] : this.get('squad').memberships;
  }

  private sorted() {
    const result: Manager[] = [];
    const visiting = new Set<string>();
    const done = new Set<string>();
    const visit = (id: string) => {
      if (done.has(id)) return;
      if (visiting.has(id)) throw new Error('Manager 循环依赖 ' + [...visiting, id].join(' → '));
      visiting.add(id);
      const manager = this.get(id);
      for (const dependency of manager.requires ?? []) visit(dependency);
      visiting.delete(id);
      done.add(id);
      result.push(manager);
    };
    for (const id of this.entries.keys()) visit(id);
    return result;
  }

  async start(context: BotContext) {
    if (this.context || this.ended) throw new Error('Manager 已启动或结束');
    this.context = context;
    for (const manager of this.sorted()) {
      await this.run(manager, async () => {
        this.started.push(manager);
        await manager.onStart?.(context);
      });
    }
  }

  async update(world: World, changes: WorldChanges, timings?: import('./debug').Timing[]) {
    for (const manager of this.started) {
      if (this.disabled.has(manager.id)) continue;
      const start = performance.now();
      await this.run(manager, () => manager.onFrame?.(world, changes));
      if (timings && timings.length < 128)
        timings.push({ kind: 'manager', name: manager.id.slice(0, 100), ms: performance.now() - start });
    }
  }

  private async run(manager: Manager, hook: () => void | Promise<void>) {
    if (this.disabled.has(manager.id)) return;
    try {
      for (const id of manager.requires ?? []) this.get(id);
      await hook();
    } catch (error) {
      this.disabled.add(manager.id);
      this.context?.log('已停用 Manager ' + manager.id + ' · ' + String(error));
    }
  }

  async end() {
    if (this.ended) return;
    this.ended = true;
    for (const manager of this.started.reverse()) {
      try {
        await manager.onEnd?.();
      } catch (error) {
        this.context?.log('Manager 清理失败 ' + manager.id + ' · ' + String(error));
      }
    }
    this.started.length = 0;
  }
}
