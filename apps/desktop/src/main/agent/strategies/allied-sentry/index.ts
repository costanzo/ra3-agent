import type { AgentModule, FrameContext, Intent, StrategyProfile, TaskUnitIntent } from '../../core/contracts';
import { scoutPolicy } from '../allied-baseline/scout';

class SentryTask implements AgentModule {
  readonly id = 'sentry';
  private next?: TaskUnitIntent;
  private readonly blocked = new Set<string>();

  onFrame({ frame: { world }, units }: FrameContext): void {
    if (this.next) units.release(this.next.unitId);
    this.next = undefined;
    for (const unit of world.soldiers.values()) {
      if (!unit.stance || unit.stance === 'hold_ground' || this.blocked.has(unit.id) || !units.claim(unit.id)) continue;
      this.next = { matchId: world.matchId, sequence: world.sequence, unitId: unit.id,
        reason: 'task', label: '步兵原地警戒', action: { type: 'hold_ground' } };
      break;
    }
  }

  candidate() { return this.next; }

  onFailure(intent: Intent): void {
    if ('unitId' in intent) this.blocked.add(intent.unitId);
  }

  onResume(): void { this.blocked.clear(); }
}

export const alliedSentry: StrategyProfile = {
  id: 'allied-sentry',
  version: 1,
  create: () => ({ scout: scoutPolicy, modules: ['scout', new SentryTask()] }),
};
