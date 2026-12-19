import type { AgentManager, Position, VisibleEnemy } from '../contracts';
import type { IntelManager } from './intel-manager';

export interface TargetPreview {
  readonly id: string;
  readonly playerId: number;
  readonly typeId?: string;
  readonly position: Position;
}

export class TargetingManager implements AgentManager {
  readonly id = 'targeting';

  constructor(private readonly intel: IntelManager) {}

  select(
    origins: readonly Position[],
    radius: number,
    accepts?: (enemy: VisibleEnemy) => boolean,
  ): TargetPreview | undefined {
    let best: TargetPreview | undefined;
    let bestDistance = Infinity;
    for (const enemy of this.intel.visibleNearAny(origins, radius)) {
      if (
        !enemy.id ||
        enemy.playerId === undefined ||
        (enemy.health && enemy.health.current <= 0) ||
        accepts?.(enemy) === false
      )
        continue;
      const distance = origins.reduce(
        (nearest, origin) => Math.min(nearest, Math.hypot(origin.x - enemy.position.x, origin.y - enemy.position.y)),
        Infinity,
      );
      if (
        distance < bestDistance ||
        (distance === bestDistance &&
          best &&
          (enemy.playerId < best.playerId || (enemy.playerId === best.playerId && enemy.id < best.id)))
      ) {
        bestDistance = distance;
        best = { id: enemy.id, playerId: enemy.playerId, typeId: enemy.typeId, position: enemy.position };
      }
    }
    return best;
  }
}
