import type { ReinforcementGoalV1 } from '../../strategy-script';
import type {
  AgentMode,
  AgentManager,
  CommandFailure,
  Frame,
  FrameContext,
  Intent,
  ProductionPlanner,
  ReadyFrame,
  ReinforcementPlan,
  ReinforcementStatus,
  WorldView,
} from '../contracts';
import { planReinforcementGoal } from '../production-planner';
import type { ReinforcementScriptManager, ScriptPlan } from './reinforcement-script-manager';

type ProductionPlan =
  | ReinforcementPlan
  | {
      state:
        | 'disabled'
        | 'paused'
        | 'waiting_for_opening'
        | 'pending'
        | 'unknown'
        | 'unavailable'
        | Extract<ScriptPlan, string>;
    };

export class ProductionManager implements AgentManager {
  readonly id = 'reinforcement';
  enabled = false;
  private readonly manual = new Set<string>();
  private readonly rejected = new Set<string>();
  private suspended?: 'unknown' | 'unavailable';
  private lastPlan?: { sequence: number; plan: ReinforcementPlan; script?: Exclude<ScriptPlan, string> };

  constructor(
    private readonly planner: ProductionPlanner,
    readonly script: ReinforcementScriptManager,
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

  onFrame({ frame, mode, observations, defer }: FrameContext): void {
    const active = this.script.active;
    if (!active || this.plan(frame, mode).state !== 'script_evaluating') return;
    const revision = this.script.status.revision;
    defer(
      active.evaluate(observations.economy.production(frame.world)),
      goal => this.script.accept(frame.world.sequence, revision, goal),
      error => {
        this.script.fail(revision, error instanceof Error ? error.message : '脚本运行失败');
      },
    );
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
    const script = this.script.plan(world.sequence);
    if (typeof script === 'string') return { state: script };
    if (this.lastPlan?.sequence === world.sequence && this.lastPlan.script === script) return this.lastPlan.plan;
    const planned = this.preview(world, script?.goal);
    const plan =
      script && planned.state === 'ready'
        ? { ...planned, intent: { ...planned.intent, script: script.version } }
        : planned;
    this.lastPlan = { sequence: world.sequence, plan, script };
    return plan;
  }

  preview(world: WorldView, goal?: ReinforcementGoalV1 | null): ReinforcementPlan {
    const excluded = new Set([...this.manual, ...this.rejected]);
    const plan = goal === undefined ? this.planner(world, excluded) : planReinforcementGoal(world, excluded, goal);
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
