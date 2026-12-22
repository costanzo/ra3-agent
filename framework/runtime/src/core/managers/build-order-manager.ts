import type {
  AgentMode,
  AgentManager,
  CommandFailure,
  Frame,
  FrameContext,
  Intent,
  OpeningPlan,
  OpeningStatus,
  OpeningStep,
  ReadyFrame,
  StrategyPolicies,
} from '../contracts';
import { OpeningRun } from '../opening-run';
import type { BuildingManager } from './building-manager';
import type { PlacementManager } from './placement-manager';

export class BuildOrderManager implements AgentManager {
  readonly id = 'construction';
  private run?: OpeningRun;

  constructor(
    readonly steps: readonly OpeningStep[],
    private readonly pending: () => boolean,
    private readonly placement: PlacementManager,
    private readonly buildings: BuildingManager,
    private readonly priority?: StrategyPolicies['openingPriority'],
  ) {}

  get savingKind() {
    if (this.run?.decision.state === 'waiting_for_funds') return this.run.decision.kind ?? undefined;
  }

  canControl(frame: ReadyFrame): boolean {
    return frame.canBuild && !!this.run?.active;
  }

  configure(plan: OpeningPlan, frame: ReadyFrame): boolean {
    if (
      this.run ||
      this.pending() ||
      !this.yards(frame).some(yard => yard.id === plan.yardId) ||
      this.steps.some(({ kind }) => !plan.locations[kind])
    )
      return false;
    this.run = new OpeningRun(
      plan,
      this.steps,
      this.buildings,
      point => this.placement.inspect(point) === 'unverified',
    );
    this.run.step(frame.world);
    return true;
  }

  clear(): void {
    this.run = undefined;
  }

  onFrame({ frame: { world }, observations }: FrameContext): void {
    if (!this.pending())
      this.run?.step(world, (remaining, yard) => this.priority?.(world, remaining, observations, yard));
  }

  candidate() {
    return this.run?.decision.intent;
  }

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
      configured: !!this.run,
      yards,
      steps: this.steps,
      state: this.run?.active && (mode === 'paused' || !frame.world) ? 'paused' : (this.run?.decision.state ?? 'idle'),
      kind: this.run?.decision.kind ?? null,
      command: this.run ? command : null,
    };
  }

  private yards(frame: Frame) {
    if (!frame.world || !this.steps.length) return [];
    return this.buildings.yards().filter(yard => this.steps.every(({ kind }) => yard.costs.has(kind)));
  }
}
