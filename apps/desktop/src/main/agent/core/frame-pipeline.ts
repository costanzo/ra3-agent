import type { CommandExecutor } from './command-executor';
import type { AgentModule, CommandFailure, FrameContext, Intent, IntentCandidates, ReadyFrame,
  SquadDecision, StrategyPolicies, WorldView } from './contracts';
import { UnitClaims } from './managers/unit-claims';

export class FramePipeline {
  private readonly modules = new Map<string, AgentModule>();
  private readonly units: UnitClaims;
  private readonly manualBuildings = new Map<string, string | null>();
  private generation = 0;
  private processed?: number;
  private submitted?: number;

  constructor(
    matchId: string, modules: readonly AgentModule[],
    private readonly policies: StrategyPolicies,
    private readonly phase: () => SquadDecision['phase'],
    private readonly commands: CommandExecutor,
  ) {
    this.units = new UnitClaims(() => commands.pendingUnits());
    for (const module of modules) {
      if (!module.id || this.modules.has(module.id)) throw new Error('Invalid or duplicate Agent module: ' + module.id);
      this.modules.set(module.id, module);
    }
    for (const module of modules) module.onStart?.(matchId);
  }

  invalidate(): void { this.generation++; }

  resume(): void {
    this.processed = undefined;
    this.units.resume();
    for (const module of this.modules.values()) module.onResume?.();
  }

  end(): void {
    this.invalidate();
    for (const module of this.modules.values()) module.onEnd?.();
  }

  takeOver(unitId: string, world: WorldView | null): void {
    this.units.takeOver(unitId);
    for (const module of this.modules.values()) module.onTakeOver?.(unitId, world);
  }

  takeOverBuilding(id: string): void {
    this.manualBuildings.set(id, null);
    for (const module of this.modules.values()) module.onBuildingTakeOver?.(id);
  }

  authorizeBuilding(id: string, owner: string): void {
    if (this.manualBuildings.has(id)) this.manualBuildings.set(id, owner);
  }

  canControl(frame: ReadyFrame): boolean {
    return [...this.modules.values()].some(module => module.canControl?.(frame) ?? (module.candidate && frame.canControl));
  }

  failure(owner: string, intent: Intent, failure: CommandFailure) {
    return this.modules.get(owner)?.onFailure?.(intent, failure);
  }

  step(frame: ReadyFrame, mode: FrameContext['mode'], currentFrame: () => ReadyFrame | undefined, publish: () => void): void {
    const { sequence } = frame.world;
    if (sequence === this.processed) return;
    this.processed = sequence;
    const generation = ++this.generation;
    const waiting = new Set<string>();
    const failed = new Set<string>();

    const dispatch = () => {
      const current = currentFrame();
      if (current && mode === 'control' && this.submitted !== sequence) this.dispatch(current, waiting, failed);
    };

    for (const [id, module] of this.modules) {
      const defer: FrameContext['defer'] = (work, accept, reject) => {
        if (waiting.has(id)) throw new Error('Multiple pending evaluations for module: ' + id);
        waiting.add(id);
        const settle = (apply: () => void) => {
          if (this.generation !== generation || !currentFrame()) return;
          waiting.delete(id);
          apply();
          dispatch();
          publish();
        };
        void work.then(value => settle(() => accept(value)), error => settle(() => {
          failed.add(id);
          reject(error);
        }));
      };
      module.onFrame?.({ frame, mode, units: this.units.forTask(id, frame.world), defer });
    }
    dispatch();
  }

  private dispatch(frame: ReadyFrame, waiting: ReadonlySet<string>, failed: ReadonlySet<string>): void {
    const candidates: Record<string, Intent> = Object.create(null);
    for (const [id, module] of this.modules) {
      if (failed.has(id) || waiting.has(id) || module.canControl?.(frame) === false) continue;
      const intent = module.candidate?.(frame);
      if (!intent || !this.commands.available(id, intent, frame)) continue;
      if ('unitId' in intent && !this.units.owns(id, intent.unitId)) continue;
      if ('buildingId' in intent && this.manualBuildings.has(intent.buildingId)
        && this.manualBuildings.get(intent.buildingId) !== id) continue;
      candidates[id] = intent;
    }
    const id = this.choose(candidates, waiting);
    if (id && candidates[id] && this.commands.dispatch(id, candidates[id], frame)) this.submitted = frame.world.sequence;
  }

  private choose(candidates: IntentCandidates, waiting: ReadonlySet<string>): string | undefined {
    if (this.policies.chooseAction) {
      if (!waiting.size) return this.policies.chooseAction(candidates, this.phase());
      return;
    }
    const order = this.policies.actionOrder?.(candidates, this.phase()) ?? this.modules.keys();
    for (const id of order) {
      if (waiting.has(id)) return;
      if (candidates[id]) return id;
    }
  }
}
