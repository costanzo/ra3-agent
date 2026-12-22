import type {
  AgentMode,
  AgentManager,
  CommandFailure,
  Frame,
  Intent,
  ProductionPlanner,
  ReadyFrame,
  ReinforcementPlan,
  ReinforcementStatus,
  WorldView,
} from '../contracts';

type ProductionPlan = ReinforcementPlan | { state: Exclude<ReinforcementStatus['state'], ReinforcementPlan['state']> };

export class ProductionManager implements AgentManager {
  readonly id = 'reinforcement';
  enabled = false;
  private readonly manual = new Set<string>();
  private readonly rejected = new Set<string>();
  private suspended?: 'unknown' | 'unavailable';
  private lastPlan?: { sequence: number; plan: ReinforcementPlan };

  constructor(
    private readonly planner: ProductionPlanner,
    private readonly pending: () => boolean,
    private readonly savingForOpening: () => boolean,
  ) {}

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      this.suspended = undefined;
      this.rejected.clear();
      this.lastPlan = undefined;
    }
  }

  canControl(frame: ReadyFrame): boolean {
    return this.enabled && frame.canTrain;
  }

  candidate(frame: ReadyFrame) {
    const result = this.plan(frame, 'control');
    return result.state === 'ready' ? result.intent : undefined;
  }

  onBuildingTakeOver(buildingId: string): void {
    this.manual.add(buildingId);
    this.lastPlan = undefined;
  }

  onFailure(intent: Intent, failure: CommandFailure): void {
    if (!('buildingId' in intent)) return;
    if (failure === 'rejected') {
      this.rejected.add(intent.buildingId);
      this.lastPlan = undefined;
    } else {
      this.suspended = failure;
    }
  }

  private plan(frame: Frame, mode: AgentMode): ProductionPlan {
    if (!this.enabled) return { state: 'disabled' };
    if (mode === 'paused' || !frame.world) return { state: 'paused' };
    if (this.suspended) return { state: this.suspended };
    if (this.pending()) return { state: 'pending' };
    if (this.savingForOpening()) return { state: 'waiting_for_opening' };
    if (!frame.canTrain) return { state: 'no_producer' };
    const { world } = frame;
    if (this.lastPlan?.sequence === world.sequence) return this.lastPlan.plan;
    const plan = this.planTraining(world);
    this.lastPlan = { sequence: world.sequence, plan };
    return plan;
  }

  private planTraining(world: WorldView): ReinforcementPlan {
    const excluded = new Set([...this.manual, ...this.rejected]);
    const plan = this.planner(world, excluded);
    if (plan.state === 'ready') {
      const { intent } = plan;
      const producer = world.production?.producers.get(intent.buildingId);
      if (
        excluded.has(intent.buildingId) ||
        !producer?.options.has(intent.action.kind) ||
        intent.matchId !== world.matchId ||
        intent.sequence !== world.sequence
      )
        return { state: 'no_producer' };
    }
    return plan;
  }

  status(frame: Frame, mode: AgentMode, command: ReinforcementStatus['command']): ReinforcementStatus {
    const plan = this.plan(frame, mode);
    return {
      enabled: this.enabled,
      canEnable: frame.world !== null && frame.canTrain,
      state: plan.state,
      next: plan.state === 'ready' ? plan.intent.action.kind : null,
      command,
    };
  }
}
