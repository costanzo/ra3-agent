import type { AgentMode, CommandFailure, ConstructionIntent, ConstructionYard, Frame, OpeningPlan,
  OpeningStatus, OpeningStep, ProductionPlanner, ReinforcementPlan, ReinforcementStatus, TrainIntent, WorldView } from '../contracts';
import { OpeningRun } from './opening';

type ProductionPlan = ReinforcementPlan | {
  state: 'disabled' | 'paused' | 'waiting_for_opening' | 'pending' | 'unknown' | 'unavailable';
};

export class ProductionManager {
  enabled = false;
  private opening?: OpeningRun;
  private readonly manual = new Set<string>();
  private readonly rejected = new Set<string>();
  private suspended?: 'unknown' | 'unavailable';
  private lastPlan?: { sequence: number; plan: ReinforcementPlan };

  constructor(readonly steps: readonly OpeningStep[], private readonly planner: ProductionPlanner) {}

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      this.suspended = undefined;
      this.rejected.clear();
      this.lastPlan = undefined;
    }
  }

  configure(plan: OpeningPlan, frame: Extract<Frame, { world: WorldView }>): boolean {
    if (this.opening || !this.yards(frame).some(yard => yard.id === plan.yardId)
      || this.steps.some(({ kind }) => !plan.locations[kind])) return false;
    this.opening = new OpeningRun(plan, this.steps);
    this.opening.step(frame.world);
    return true;
  }

  get activeOpening(): boolean {
    return this.opening?.active ?? false;
  }

  stepOpening(world: WorldView) {
    return this.opening?.step(world);
  }

  clearOpening(): void {
    this.opening = undefined;
  }

  takeOver(buildingId: string): void {
    this.manual.add(buildingId);
    this.lastPlan = undefined;
    if (this.opening?.plan.yardId === buildingId) this.opening.stop('manual');
  }

  commandFailed(intent: ConstructionIntent | TrainIntent, failure: CommandFailure): void {
    if (intent.action.type !== 'train') this.opening?.stop(failure);
    else if (failure === 'rejected') {
      this.rejected.add(intent.buildingId);
      this.lastPlan = undefined;
    } else {
      this.suspended = failure;
    }
  }

  plan(frame: Frame, mode: AgentMode, pending: boolean): ProductionPlan {
    if (!this.enabled) return { state: 'disabled' };
    if (mode === 'paused' || !frame.world) return { state: 'paused' };
    if (this.suspended) return { state: this.suspended };
    if (pending) return { state: 'pending' };
    if (this.opening?.decision.state === 'waiting_for_funds') return { state: 'waiting_for_opening' };
    if (!frame.canTrain) return { state: 'no_producer' };
    const { world } = frame;
    if (this.lastPlan?.sequence === world.sequence) return this.lastPlan.plan;

    const excluded = new Set([...this.manual, ...this.rejected]);
    let plan = this.planner(world, excluded);
    if (plan.state === 'ready') {
      const { intent } = plan;
      const producer = world.production?.producers.get(intent.buildingId);
      if (excluded.has(intent.buildingId) || !producer?.options.has(intent.action.kind)
        || intent.matchId !== world.matchId || intent.sequence !== world.sequence) plan = { state: 'no_producer' };
    }
    this.lastPlan = { sequence: world.sequence, plan };
    return plan;
  }

  openingStatus(frame: Frame, mode: AgentMode, pending: boolean, command: OpeningStatus['command']): OpeningStatus {
    const yards = this.yards(frame).map(({ id, position }) => ({ id, position }));
    return {
      canConfigure: yards.length > 0 && !pending,
      configured: !!this.opening,
      yards,
      steps: this.steps,
      state: this.opening?.active && (mode === 'paused' || !frame.world) ? 'paused' : this.opening?.decision.state ?? 'idle',
      kind: this.opening?.decision.kind ?? null,
      command: this.opening ? command : null,
    };
  }

  reinforcementStatus(frame: Frame, mode: AgentMode, pending: boolean, command: ReinforcementStatus['command']): ReinforcementStatus {
    const plan = this.plan(frame, mode, pending);
    return {
      enabled: this.enabled,
      canEnable: frame.world !== null && frame.canTrain,
      state: plan.state,
      next: plan.state === 'ready' ? plan.intent.action.kind : null,
      command,
    };
  }

  private yards(frame: Frame): ConstructionYard[] {
    if (!this.steps.length) return [];
    return [...(frame.world?.construction?.yards.values() ?? [])].filter(yard => (
      this.steps.every(({ kind }) => yard.costs.has(kind))
    ));
  }
}
