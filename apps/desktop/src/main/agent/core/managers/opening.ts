import type { AgentMode, AgentModule, CommandFailure, Frame, FrameContext, Intent, OpeningDecision, OpeningPlan,
  OpeningStatus, OpeningStep, OpeningStop, ReadyFrame, WorldView } from '../contracts';

export class OpeningManager implements AgentModule {
  readonly id = 'construction';
  private run?: OpeningRun;

  constructor(readonly steps: readonly OpeningStep[], private readonly pending: () => boolean) {}

  get saving(): boolean { return this.run?.decision.state === 'waiting_for_funds'; }

  canControl(frame: ReadyFrame): boolean { return frame.canBuild && !!this.run?.active; }

  configure(plan: OpeningPlan, frame: ReadyFrame): boolean {
    if (this.run || this.pending() || !this.yards(frame).some(yard => yard.id === plan.yardId)
      || this.steps.some(({ kind }) => !plan.locations[kind])) return false;
    this.run = new OpeningRun(plan, this.steps);
    this.run.step(frame.world);
    return true;
  }

  clear(): void { this.run = undefined; }

  onFrame({ frame }: FrameContext): void {
    if (!this.pending()) this.run?.step(frame.world);
  }

  candidate() { return this.run?.decision.intent; }

  onBuildingTakeOver(id: string): void {
    if (this.run?.plan.yardId === id) this.run.stop('manual');
  }

  onFailure(intent: Intent, failure: CommandFailure): void {
    if ('buildingId' in intent && this.run?.plan.yardId === intent.buildingId) this.run.stop(failure);
  }

  status(frame: Frame, mode: AgentMode, command: OpeningStatus['command']): OpeningStatus {
    const yards = this.yards(frame).map(({ id, position }) => ({ id, position }));
    return {
      canConfigure: yards.length > 0 && !this.pending(),
      configured: !!this.run, yards, steps: this.steps,
      state: this.run?.active && (mode === 'paused' || !frame.world) ? 'paused' : this.run?.decision.state ?? 'idle',
      kind: this.run?.decision.kind ?? null,
      command: this.run ? command : null,
    };
  }

  private yards(frame: Frame) {
    if (!this.steps.length) return [];
    return [...(frame.world?.construction?.yards.values() ?? [])].filter(yard =>
      this.steps.every(({ kind }) => yard.costs.has(kind)));
  }
}

export class OpeningRun {
  private index = 0;
  private stopped?: OpeningStop;
  private latest: OpeningDecision;

  constructor(readonly plan: OpeningPlan, private readonly steps: readonly OpeningStep[]) {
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
