import { controllableUnit, type TaskUnits, type WorldView } from '../contracts';

export class UnitRoleManager {
  private readonly owners = new Map<string, string>();
  private readonly manual = new Set<string>();

  constructor(private readonly pending: () => Iterable<[string, string]>) {}

  owns(owner: string, id: string): boolean {
    return this.owners.get(id) === owner;
  }

  get manualIds(): ReadonlySet<string> {
    return this.manual;
  }

  forTask(owner: string, world: WorldView): TaskUnits {
    const reserved = () => {
      const ids = new Set(this.manual);
      for (const [id, task] of this.owners) if (task !== owner) ids.add(id);
      for (const [id, task] of this.pending()) if (task !== owner) ids.add(id);
      return ids;
    };
    return {
      reserved,
      claim: id => {
        if (this.owns(owner, id)) return true;
        if (
          this.owners.has(id) ||
          this.manual.has(id) ||
          (!controllableUnit(world, id) &&
            !world.deployment?.has(id) &&
            !world.aircraft?.has(id) &&
            !world.evacuations?.some(group => group.passengers.some(p => p.id === id)))
        )
          return false;
        for (const [pendingId, task] of this.pending()) if (pendingId === id && task !== owner) return false;
        this.owners.set(id, owner);
        return true;
      },
      release: id => {
        if (this.owns(owner, id)) this.owners.delete(id);
      },
    };
  }

  takeOver(id: string): void {
    this.owners.delete(id);
    this.manual.add(id);
  }

  returnControl(id: string) {
    this.manual.delete(id);
  }

  resume(): void {
    this.manual.clear();
  }
}
