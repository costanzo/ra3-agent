import type { AgentManager, Position, ReadyFrame, VisibleEnemy } from '../contracts';
import { withinRadius } from '../spatial';

const CONTACT_MEMORY_MS = 15_000;

interface EnemySighting {
  readonly enemy: VisibleEnemy;
  readonly lastSeenAt: number;
}

export class IntelManager implements AgentManager {
  readonly id = 'intel';
  private visible: readonly VisibleEnemy[] = [];
  private readonly sightings = new Map<string, EnemySighting>();

  onSnapshot({ world }: ReadyFrame): void {
    this.visible = world.visibleEnemies;
    for (const [key, sighting] of this.sightings) {
      if (world.capturedAt - sighting.lastSeenAt >= CONTACT_MEMORY_MS) this.sightings.delete(key);
    }
    for (const enemy of this.visible) {
      if (enemy.id && enemy.playerId !== undefined) {
        this.sightings.set(JSON.stringify([enemy.playerId, enemy.id]), { enemy, lastSeenAt: world.capturedAt });
      }
    }
  }

  visibleNear(position: Position, radius: number): readonly VisibleEnemy[] {
    return this.visibleNearAny([position], radius);
  }

  visibleNearAny(positions: readonly Position[], radius: number): readonly VisibleEnemy[] {
    return this.visible.filter(enemy => positions.some(position => withinRadius(enemy.position, position, radius)));
  }

  lastSeen(playerId: number, observationId: string): EnemySighting | undefined {
    return this.sightings.get(JSON.stringify([playerId, observationId]));
  }
}
