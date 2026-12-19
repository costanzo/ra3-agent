import type { AgentManager, NavigationGrid, ObservedBuilding, Position, ReadyFrame } from '../contracts';
import { withinRadius } from '../spatial';

export class MapManager implements AgentManager {
  readonly id = 'map';
  private buildings: readonly ObservedBuilding[] = [];
  private grid?: NavigationGrid;

  onSnapshot({ world }: ReadyFrame): void {
    this.buildings = world.buildings ?? [];
    this.grid = world.navigationGrid;
  }

  navigationGrid(): NavigationGrid | undefined {
    return this.grid;
  }

  structures(ownership?: ObservedBuilding['ownership']): readonly ObservedBuilding[] {
    return this.buildings.filter(building => ownership === undefined || building.ownership === ownership);
  }

  structuresNear(position: Position, radius: number): readonly ObservedBuilding[] {
    return this.buildings.filter(building => withinRadius(building.position, position, radius));
  }
}
