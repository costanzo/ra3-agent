import type { AgentManager, ObservedBuilding, VisibleEnemy } from '../contracts';
import type { IntelManager } from './intel-manager';
import type { MapManager } from './map-manager';

const BASE_THREAT_RADIUS = 350;

interface BaseThreat {
  readonly yard: ObservedBuilding;
  readonly enemies: readonly VisibleEnemy[];
}

export class BaseManager implements AgentManager {
  readonly id = 'bases';
  private bases: readonly BaseThreat[] = [];

  constructor(
    private readonly map: MapManager,
    private readonly intel: IntelManager,
  ) {}

  onSnapshot(): void {
    this.bases = this.map
      .structures('local')
      .filter(building => building.constructionYard)
      .map(yard => ({ yard, enemies: this.intel.visibleNear(yard.position, BASE_THREAT_RADIUS) }));
  }

  threats(): readonly BaseThreat[] {
    return this.bases;
  }
}
