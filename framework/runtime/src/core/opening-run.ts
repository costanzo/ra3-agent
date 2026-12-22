import type {
  ConstructionKind,
  ConstructionYard,
  OpeningDecision,
  OpeningPlan,
  OpeningStep,
  OpeningStop,
  WorldPoint,
  WorldView,
} from './contracts';
import type { BuildingManager } from './managers/building-manager';

type OpeningPriority = (remaining: readonly OpeningStep[], yard: ConstructionYard) => ConstructionKind | undefined;

export class OpeningRun {
  private readonly completed = new Set<ConstructionKind>();
  private stopped?: OpeningStop;
  private latest: OpeningDecision;

  constructor(
    readonly plan: OpeningPlan,
    private readonly steps: readonly OpeningStep[],
    private readonly buildings: Pick<BuildingManager, 'plan'>,
    private readonly canTrySite?: (point: WorldPoint) => boolean,
  ) {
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

  step(world: WorldView, prioritize?: OpeningPriority): OpeningDecision {
    this.latest = this.evaluate(world, prioritize);
    return this.latest;
  }

  private evaluate(world: WorldView, prioritize?: OpeningPriority): OpeningDecision {
    if (this.stopped || this.latest.state === 'complete') return this.latest;
    const { construction } = world;
    if (!construction?.complete) return { state: 'waiting_for_snapshot', kind: this.latest.kind };
    const owned = new Set(construction.owned.map(building => building.kind));
    if (this.latest.kind && owned.has(this.latest.kind)) this.completed.add(this.latest.kind);
    const remaining: OpeningStep[] = [];
    for (const step of this.steps) {
      if (this.completed.has(step.kind)) continue;
      if (owned.has(step.kind)) {
        if (!remaining.length) this.completed.add(step.kind);
      } else {
        remaining.push(step);
      }
    }
    if (!remaining.length) return { state: 'complete', kind: null };
    const yard = construction.yards.get(this.plan.yardId);
    const queued = yard?.queue.flatMap(item => (item.kind ? [item.kind] : [])) ?? [];
    const preference = yard && !yard.queue.length ? prioritize?.(remaining, yard) : undefined;
    const selected =
      remaining.find(step => step.kind === this.latest.kind && queued.includes(step.kind)) ??
      remaining.find(step => queued.includes(step.kind)) ??
      remaining.find(step => step.kind === preference);
    const { kind } = selected ?? remaining[0];
    const position = this.plan.locations[kind];
    if (!yard || !position) return { state: 'waiting_for_yard', kind };
    if (this.canTrySite?.(position) === false) {
      this.stopped = 'unavailable';
      return { state: 'unavailable', kind };
    }

    return this.buildings.plan(world, yard, kind, position);
  }
}
