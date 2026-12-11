import type { OpeningDecision, OpeningPlan, OpeningStep, OpeningStop, WorldPoint, WorldView } from './contracts';

export class OpeningRun {
  private index = 0;
  private stopped?: OpeningStop;
  private latest: OpeningDecision;

  constructor(readonly plan: OpeningPlan, private readonly steps: readonly OpeningStep[],
    private readonly canTrySite?: (point: WorldPoint) => boolean) {
    this.latest = { state: 'waiting_for_snapshot', kind: steps[0]?.kind ?? null };
  }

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
    while (this.index < this.steps.length && construction.owned.some(building => (
      building.kind === this.steps[this.index].kind
    ))) ++this.index;
    const step = this.steps[this.index];
    if (!step) return { state: 'complete', kind: null };
    const { kind } = step;
    const yard = construction.yards.get(this.plan.yardId);
    const cost = yard?.costs.get(kind);
    const position = this.plan.locations[kind];
    if (!yard || cost === undefined || !position) return { state: 'waiting_for_yard', kind };
    if (this.canTrySite?.(position) === false) {
      this.stopped = 'unavailable';
      return { state: 'unavailable', kind };
    }

    const { matchId, sequence } = world;
    const buildingId = yard.id;
    if (yard.queue.some(item => item.kind === kind && item.ready)) {
      return {
        state: 'ready_to_place', kind,
        intent: { matchId, sequence, buildingId, action: { type: 'place', kind, position } },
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
