import type { AgentManager, Position, WorldPoint } from '../contracts';
import { validWorldPoint } from '../placement';
import type { MapManager } from './map-manager';

export class PlacementManager implements AgentManager {
  readonly id = 'placement';

  constructor(private readonly map: MapManager) {}

  inspect(point: WorldPoint): 'invalid' | 'occupied' | 'unverified' {
    if (!validWorldPoint(point)) return 'invalid';
    // Object centers identify conflicts. The game validates footprint, terrain and build range.
    return this.map.structuresNear(point, 1).length ? 'occupied' : 'unverified';
  }

  rank(candidates: readonly WorldPoint[], near: Position): readonly WorldPoint[] {
    return candidates
      .filter(candidate => this.inspect(candidate) === 'unverified')
      .sort((a, b) => Math.hypot(a.x - near.x, a.y - near.y) - Math.hypot(b.x - near.x, b.y - near.y));
  }
}
