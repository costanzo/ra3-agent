import type { AgentManager, CommandFailure, FrameContext, Intent, MatchObservations, SquadDecision, SquadMember,
  SquadPolicy, TaskUnits, WorldView } from '../contracts';
import type { TargetPreview } from './targeting-manager';

export class SquadManager implements AgentManager {
  readonly id = 'squad';
  private members?: SquadMember[];
  private readonly blocked = new Set<string>();
  private retreatUntil = 0;
  private units?: TaskUnits;
  private observations?: MatchObservations;
  decision?: SquadDecision;
  targetPreview?: TargetPreview;

  constructor(private readonly policy: SquadPolicy, private readonly reinforce: () => boolean) {}

  get memberIds(): readonly string[] {
    return this.members?.map(member => member.id) ?? [];
  }

  onFrame({ frame: { world }, units, observations }: FrameContext): void {
    this.units = units;
    this.observations = observations;
    const reserved = units.reserved();
    const candidates = this.members
      ? this.policy.reinforce(world, this.members, reserved, this.reinforce())
      : this.policy.select(world, reserved);
    const assigned = new Set<string>();
    const previous = new Set(this.memberIds);
    const members = candidates.filter(member => {
      if (!previous.has(member.id) && !world.soldiers.has(member.id)) return false;
      if (assigned.has(member.id) || !units.claim(member.id)) return false;
      assigned.add(member.id);
      return true;
    });
    for (const id of previous) if (!assigned.has(id) && !this.blocked.has(id)) units.release(id);
    if (this.members || members.length) this.members = members;
    this.decide(world, members);
  }

  candidate() {
    return this.decision?.next ?? undefined;
  }

  onTakeOver(unitId: string, world: WorldView | null): void {
    if (!this.members?.some(member => member.id === unitId)) return;
    this.members = this.members.filter(member => member.id !== unitId);
    if (world) this.decide(world, this.members);
  }

  onFailure(intent: Intent, failure: CommandFailure) {
    if ('unitId' in intent) this.blocked.add(intent.unitId);
    if (failure === 'unavailable') return 'observe' as const;
  }

  onResume(): void {
    for (const id of [...this.memberIds, ...this.blocked]) this.units?.release(id);
    this.members = undefined;
    this.decision = undefined;
    this.targetPreview = undefined;
    this.retreatUntil = 0;
    this.blocked.clear();
  }

  private decide(world: WorldView, members: readonly SquadMember[]): void {
    const observations = this.observations;
    const decision = this.policy.decide(world, members, this.retreatUntil, this.blocked, observations);
    this.retreatUntil = decision.retreatUntil;
    const next = decision.next;
    const eligible = next && !this.blocked.has(next.unitId) && members.some(member => member.id === next.unitId);
    this.decision = eligible ? decision : { ...decision, next: null };
    const radius = this.policy.targetPreviewRadius;
    if (radius === undefined || !observations) {
      this.targetPreview = undefined;
      return;
    }
    const origin = members.flatMap(({ id }) => {
      const soldier = this.blocked.has(id) ? undefined : world.soldiers.get(id);
      return soldier ? [soldier.position] : [];
    });
    this.targetPreview = observations.targeting.select(origin, radius);
  }
}
