import type { SquadDecision, SquadMember, SquadPolicy, WorldView } from '../contracts';

export class UnitAssignments {
  private members?: SquadMember[];
  private readonly manual = new Set<string>();
  private readonly blocked = new Set<string>();
  private retreatUntil = 0;
  decision?: SquadDecision;

  constructor(private readonly policy: SquadPolicy) {}

  get memberIds(): readonly string[] {
    return this.members?.map(member => member.id) ?? [];
  }

  step(world: WorldView, reinforce: boolean, scout?: string): SquadDecision {
    const reserved = new Set(this.manual);
    if (scout) reserved.add(scout);
    const assigned = new Set<string>();
    const previous = new Set(this.members?.map(member => member.id));
    const candidates = this.members
      ? this.policy.reinforce(world, this.members, reserved, reinforce)
      : this.policy.select(world, reserved);
    const members = candidates.filter(member => {
      if (reserved.has(member.id) || assigned.has(member.id)) return false;
      if (!previous.has(member.id) && !world.soldiers.has(member.id)) return false;
      assigned.add(member.id);
      return true;
    });
    if (this.members || members.length) this.members = members;
    return this.decide(world, members);
  }

  reservedForScout(pendingSquadUnit?: string): ReadonlySet<string> {
    const reserved = new Set([...this.manual, ...this.blocked, ...(this.members?.map(member => member.id) ?? [])]);
    if (pendingSquadUnit) reserved.add(pendingSquadUnit);
    return reserved;
  }

  takeOver(unitId: string, world: WorldView | null): void {
    this.manual.add(unitId);
    if (!this.members?.some(member => member.id === unitId)) return;
    this.members = this.members.filter(member => member.id !== unitId);
    if (world) this.decide(world, this.members);
  }

  block(unitId: string): void {
    this.blocked.add(unitId);
  }

  private decide(world: WorldView, members: readonly SquadMember[]): SquadDecision {
    const decision = this.policy.decide(world, members, this.retreatUntil, this.blocked);
    this.retreatUntil = decision.retreatUntil;
    const next = decision.next;
    const ownsUnit = next && !this.blocked.has(next.unitId) && members.some(member => member.id === next.unitId);
    this.decision = ownsUnit ? decision : { ...decision, next: null };
    return this.decision;
  }
}
