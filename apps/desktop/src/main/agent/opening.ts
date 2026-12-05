import { openingSteps, type OpeningKind, type OpeningPlan } from '../../opening-plan';
import type { ConstructionIntent } from './commands';
import type { WorldView } from './world';

type OpeningPhase = 'waiting_for_snapshot' | 'waiting_for_yard' | 'waiting_for_funds' | 'waiting_for_queue'
  | 'building' | 'ready_to_build' | 'ready_to_place' | 'complete';
export type OpeningStop = 'manual' | 'rejected' | 'unavailable' | 'unknown';

export interface OpeningDecision {
  state: OpeningPhase | OpeningStop;
  kind: OpeningKind | null;
  intent?: ConstructionIntent;
}

export class OpeningRun {
  private index = 0;
  private stopped?: OpeningStop;
  private latest: OpeningDecision = { state: 'waiting_for_snapshot', kind: openingSteps[0].kind };

  constructor(readonly plan: OpeningPlan) {}

  get decision(): OpeningDecision {
    return this.latest;
  }

  get active(): boolean {
    return !this.stopped && this.latest.state !== 'complete';
  }

  stop(reason: OpeningStop): void {
    if (!this.active) return;
    this.stopped = reason;
    this.latest = { state: reason, kind: this.latest.kind };
  }

  step(world: WorldView): OpeningDecision {
    this.latest = this.evaluate(world);
    return this.latest;
  }

  private evaluate(world: WorldView): OpeningDecision {
    if (this.stopped || this.latest.state === 'complete') return this.latest;
    const { construction, production } = world;
    if (!construction?.complete) return { state: 'waiting_for_snapshot', kind: this.latest.kind };
    while (this.index < openingSteps.length && construction.owned.some(building => (
      building.kind === openingSteps[this.index].kind
    ))) ++this.index;
    const step = openingSteps[this.index];
    if (!step) return { state: 'complete', kind: null };
    const { kind } = step;
    const yard = construction.yards.get(this.plan.yardId);
    const cost = yard?.costs.get(kind);
    if (!yard || cost === undefined) return { state: 'waiting_for_yard', kind };

    const { matchId, sequence } = world;
    const buildingId = yard.id;
    if (yard.queue.some(item => item.kind === kind && item.ready)) {
      return {
        state: 'ready_to_place', kind,
        intent: { matchId, sequence, buildingId, action: { type: 'place', kind, position: this.plan.locations[kind] } },
      };
    }
    if (yard.queue.some(item => item.kind === kind)) return { state: 'building', kind };
    if (yard.queue.length) return { state: 'waiting_for_queue', kind };
    if (!production || production.credits === null || production.credits - production.remainingQueueCost < cost) {
      return { state: 'waiting_for_funds', kind };
    }
    return { state: 'ready_to_build', kind, intent: { matchId, sequence, buildingId, action: { type: 'build', kind } } };
  }
}
