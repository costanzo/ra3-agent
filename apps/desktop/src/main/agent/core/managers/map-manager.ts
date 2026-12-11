import type { AgentManager, ObservedBuilding, Position, ReadyFrame } from '../contracts';
import { withinRadius } from '../spatial';

export class MapManager implements AgentManager {
  readonly id = 'map';
  private buildings: readonly ObservedBuilding[] = [];

  onSnapshot({ world }: ReadyFrame): void {
    this.buildings = world.buildings ?? [];
  }

  structures(ownership?: ObservedBuilding['ownership']): readonly ObservedBuilding[] {
    return this.buildings.filter(building => ownership === undefined || building.ownership === ownership);
  }

  structuresNear(position: Position, radius: number): readonly ObservedBuilding[] {
    return this.buildings.filter(building => withinRadius(building.position, position, radius));
  }
}
