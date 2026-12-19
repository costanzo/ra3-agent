import type { AgentManager, FrameContext, Soldier } from '../contracts';
import type { PathStep } from '../movement';
import { assessLocalCombat } from './combat-manager';
import type { TargetPreview } from './targeting-manager';

export interface AttackPreviewPolicy {
  readonly minimumUnits: number;
  readonly searchRadius: number;
  readonly engagementRadius: number;
  readonly lowHealthRatio: number;
}

export type AttackPlan =
  | { readonly state: 'needed_for_defense' | 'waiting_for_units' | 'waiting_for_target' }
  | {
      readonly state: 'advance' | 'hold';
      readonly target: TargetPreview;
      readonly memberIds: readonly string[];
      readonly firstStep: PathStep;
    };

export class AttackManager implements AgentManager {
  readonly id = 'attack';
  plan?: AttackPlan;

  constructor(private readonly policy: AttackPreviewPolicy) {
    if (!Number.isSafeInteger(policy.minimumUnits) || policy.minimumUnits < 1)
      throw new Error('Invalid attack preview squad size');
  }

  onFrame(context: FrameContext): void {
    this.plan = this.preview(context);
  }

  onTakeOver(unitId: string): void {
    if (this.plan && 'memberIds' in this.plan && this.plan.memberIds.includes(unitId)) this.plan = undefined;
  }

  private preview({ frame: { world }, observations, units }: FrameContext): AttackPlan {
    if (observations.opponents.underPressure()) return { state: 'needed_for_defense' };
    const reserved = units.reserved();
    const available = [...world.soldiers.values()].filter(unit => !reserved.has(unit.id));
    if (available.length < this.policy.minimumUnits) return { state: 'waiting_for_units' };

    const target = observations.targeting.select(
      available.map(unit => unit.position),
      this.policy.searchRadius,
    );
    if (!target) return { state: 'waiting_for_target' };

    const distance = (unit: Soldier) =>
      Math.hypot(unit.position.x - target.position.x, unit.position.y - target.position.y);
    const members = available
      .filter(unit => distance(unit) <= this.policy.searchRadius)
      .sort((a, b) => distance(a) - distance(b) || a.id.localeCompare(b.id))
      .slice(0, this.policy.minimumUnits);
    if (members.length < this.policy.minimumUnits) return { state: 'waiting_for_units' };

    const enemies = observations.intel.visibleNear(target.position, this.policy.engagementRadius);
    const assessment = assessLocalCombat(members, enemies, this.policy.lowHealthRatio);
    const firstStep = observations.path.nextStep(members[0].position, target.position);
    const advance = assessment === 'hold' && firstStep.state === 'move';
    return { state: advance ? 'advance' : 'hold', target, memberIds: members.map(unit => unit.id), firstStep };
  }
}
