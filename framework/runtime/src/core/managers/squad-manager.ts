import type {
  AgentManager,
  CommandFailure,
  FrameContext,
  Intent,
  MatchObservations,
  ObservedBuilding,
  SquadDecision,
  SquadMember,
  SquadPolicy,
  TaskUnits,
  WorldView,
} from '../contracts';
import type { TargetPreview } from './targeting-manager';

interface Squad {
  readonly id: string;
  members?: SquadMember[];
  decision?: SquadDecision;
}

export class SquadManager implements AgentManager {
  readonly id = 'squad';
  private readonly squads = new Map<string, Squad>();
  private readonly blocked = new Set<string>();
  private units?: TaskUnits;
  private observations?: MatchObservations;
  decision?: SquadDecision;
  targetPreview?: TargetPreview;

  constructor(
    private readonly policy: SquadPolicy,
    private readonly reinforce: () => boolean,
  ) {}

  get memberships(): readonly { id: string; memberIds: readonly string[] }[] {
    return Array.from(this.squads.values(), squad => ({
      id: squad.id,
      memberIds: squad.members?.map(member => member.id) ?? [],
    }));
  }

  onFrame({ frame: { world }, units, observations }: FrameContext): void {
    this.units = units;
    this.observations = observations;
    const assignments = new Map<string, ObservedBuilding | undefined>();
    if (this.policy.defend && observations.threats.baseCount >= 2) {
      for (const { id, yard } of observations.threats.defensePriorities()) assignments.set(id, yard);
    } else {
      assignments.set('defense', undefined);
    }

    for (const [id, squad] of this.squads) {
      if (assignments.has(id)) continue;
      for (const member of squad.members ?? []) units.release(member.id);
      this.squads.delete(id);
    }

    const squads = new Map<string, Squad>();
    const assigned = new Set(this.memberships.flatMap(squad => squad.memberIds));
    const recruits = this.closestBases(world, assignments);
    for (const [id, yard] of assignments) {
      const squad = this.squads.get(id) ?? { id };
      const previous = new Set(squad.members?.map(member => member.id));
      const reserved = new Set([...units.reserved(), ...this.blocked, ...assigned]);
      for (const [unitId, base] of recruits) if (base !== id) reserved.add(unitId);
      for (const member of previous) reserved.delete(member);
      const candidates =
        squad.members && (squad.members.length || !yard)
          ? this.policy.reinforce(world, squad.members, reserved, this.reinforce() || !!yard)
          : yard && this.policy.defend
            ? this.policy.defend(world, reserved, yard)
            : this.policy.select(world, reserved);
      const members: SquadMember[] = [];
      const chosen = new Set<string>();
      for (const member of candidates) {
        if (reserved.has(member.id) || chosen.has(member.id)) continue;
        if (!previous.has(member.id) && !world.soldiers.has(member.id)) continue;
        if (!units.claim(member.id)) continue;
        members.push(member);
        chosen.add(member.id);
        assigned.add(member.id);
      }
      for (const member of previous) {
        if (!chosen.has(member)) {
          assigned.delete(member);
          if (!this.blocked.has(member)) units.release(member);
        }
      }
      if (squad.members || members.length) squad.members = members;
      this.decide(world, squad);
      squads.set(id, squad);
    }
    this.squads.clear();
    for (const [id, squad] of squads) this.squads.set(id, squad);
    this.publishDecision(world);
  }

  candidate() {
    return this.decision?.next ?? undefined;
  }

  onTakeOver(unitId: string, world: WorldView | null): void {
    for (const squad of this.squads.values()) {
      if (!squad.members?.some(member => member.id === unitId)) continue;
      squad.members = squad.members.filter(member => member.id !== unitId);
      if (world) this.decide(world, squad);
    }
    if (world) this.publishDecision(world);
  }

  onFailure(intent: Intent, failure: CommandFailure) {
    if ('unitId' in intent) this.blocked.add(intent.unitId);
    if (failure === 'unavailable') return 'observe' as const;
  }

  onResume(): void {
    for (const { memberIds } of this.memberships) for (const id of memberIds) this.units?.release(id);
    for (const id of this.blocked) this.units?.release(id);
    this.squads.clear();
    this.decision = undefined;
    this.targetPreview = undefined;
    this.blocked.clear();
  }

  private decide(world: WorldView, squad: Squad): void {
    const members = squad.members ?? [];
    const decision = this.policy.decide(
      world,
      members,
      squad.decision?.retreatUntil ?? 0,
      this.blocked,
      this.observations,
    );
    const next = decision.next;
    const eligible = next && !this.blocked.has(next.unitId) && members.some(member => member.id === next.unitId);
    squad.decision = eligible ? decision : { ...decision, next: null };
  }

  private closestBases(
    world: WorldView,
    assignments: ReadonlyMap<string, ObservedBuilding | undefined>,
  ): ReadonlyMap<string, string> {
    const recruits = new Map<string, string>();
    if (assignments.size < 2) return recruits;
    for (const unit of world.soldiers.values()) {
      let nearest = Infinity;
      for (const [id, yard] of assignments) {
        if (!yard) continue;
        const distance = Math.hypot(unit.position.x - yard.position.x, unit.position.y - yard.position.y);
        if (distance < nearest) {
          nearest = distance;
          recruits.set(unit.id, id);
        }
      }
    }
    return recruits;
  }

  private publishDecision(world: WorldView): void {
    const decisions = [...this.squads.values()].flatMap(squad => (squad.decision ? [squad.decision] : []));
    const selected =
      decisions.find(decision => decision.next && decision.phase === 'retreat') ??
      decisions.find(decision => decision.next) ??
      decisions[0];
    this.decision = selected && { ...selected, size: decisions.reduce((total, decision) => total + decision.size, 0) };

    const radius = this.policy.targetPreviewRadius;
    this.targetPreview =
      radius !== undefined && this.observations
        ? this.observations.targeting.select(
            this.memberships.flatMap(({ memberIds }) =>
              memberIds.flatMap(id => {
                const soldier = this.blocked.has(id) ? undefined : world.soldiers.get(id);
                return soldier ? [soldier.position] : [];
              }),
            ),
            radius,
          )
        : undefined;
  }
}
