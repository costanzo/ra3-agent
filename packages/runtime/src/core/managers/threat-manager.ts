import type { AgentManager, ObservedBuilding, VisibleEnemy } from '../contracts';
import type { BaseManager } from './base-manager';

export interface DefensePriority {
  readonly id: string;
  readonly yard: ObservedBuilding;
  readonly enemies: readonly VisibleEnemy[];
}

export class ThreatManager implements AgentManager {
  readonly id = 'threats';
  private priorities: readonly DefensePriority[] = [];
  private count = 0;

  constructor(private readonly bases: BaseManager) {}

  onSnapshot(): void {
    const priorities = new Map<string, DefensePriority>();
    for (const { yard, enemies } of this.bases.threats()) {
      const id = yard.id ? 'yard:' + yard.id : `position:${yard.position.x},${yard.position.y}`;
      priorities.set(id, { id, yard, enemies: enemies.filter(enemy => (enemy.health?.current ?? 1) > 0) });
    }
    this.count = priorities.size;
    this.priorities = [...priorities.values()]
      .filter(base => base.enemies.length > 0)
      .sort((a, b) => b.enemies.length - a.enemies.length || a.id.localeCompare(b.id));
  }

  get baseCount(): number {
    return this.count;
  }

  defensePriorities(): readonly DefensePriority[] {
    return this.priorities;
  }
}
