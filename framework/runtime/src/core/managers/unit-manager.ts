import type { AgentManager, ObservedUnit, Ownership, Position, ReadyFrame } from '../contracts';
import { withinRadius } from '../spatial';

export interface UnitQuery {
  readonly ownership?: Ownership;
  readonly typeId?: string;
  readonly near?: { readonly position: Position; readonly radius: number };
}

export class UnitManager implements AgentManager {
  readonly id = 'units';
  private units: readonly ObservedUnit[] = [];

  onSnapshot({ world }: ReadyFrame): void {
    this.units = world.observedUnits ?? [];
  }

  query({ ownership, typeId, near }: UnitQuery = {}): readonly ObservedUnit[] {
    return this.units.filter(
      unit =>
        (ownership === undefined || unit.ownership === ownership) &&
        (typeId === undefined || unit.typeId === typeId) &&
        (!near || withinRadius(unit.position, near.position, near.radius)),
    );
  }
}
