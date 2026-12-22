import type { CommandExecutor } from './command-executor';
import type { CommandUpdate } from '../command-history';
import type {
  AgentManager,
  CommandFailure,
  FrameContext,
  Intent,
  IntentCandidates,
  MatchObservations,
  ReadyFrame,
  SessionBoundary,
  SquadDecision,
  StrategyPolicies,
  WorldView,
} from './contracts';
import { UnitRoleManager } from './managers/unit-role-manager';

export class FramePipeline {
  private readonly managers = new Map<string, AgentManager>();
  private readonly units: UnitRoleManager;
  private readonly manualBuildings = new Map<string, string | null>();
  private generation = 0;
  private observed?: number;
  private processed?: number;

  constructor(
    matchId: string,
    managers: readonly AgentManager[],
    private readonly observations: MatchObservations,
    private readonly policies: StrategyPolicies,
    private readonly phase: () => SquadDecision['phase'],
    private readonly commands: CommandExecutor,
  ) {
    this.units = new UnitRoleManager(() => commands.pendingUnits());
    for (const manager of managers) {
      if (!manager.id || this.managers.has(manager.id))
        throw new Error('Invalid or duplicate Agent manager: ' + manager.id);
      this.managers.set(manager.id, manager);
    }
    for (const manager of managers) manager.onStart?.(matchId);
  }

  invalidate(reason?: string): void {
    this.commands.moves.clear();
    this.generation++;
    for (const manager of this.managers.values()) manager.onInvalidate?.(reason);
  }

  observe(frame: ReadyFrame): void {
    if (this.observed === frame.world.sequence) return;
    this.observed = frame.world.sequence;
    for (const manager of this.managers.values()) manager.onSnapshot?.(frame);
  }

  resume(preserveTakeOvers = false): void {
    this.processed = undefined;
    if (!preserveTakeOvers) this.units.resume();
    for (const manager of this.managers.values()) manager.onResume?.();
  }

  end(boundary?: SessionBoundary): void {
    this.invalidate();
    for (const manager of this.managers.values()) manager.onEnd?.(boundary);
  }

  takeOver(unitId: string, world: WorldView | null): void {
    this.commands.moves.interrupt(unitId);
    this.units.takeOver(unitId);
    for (const manager of this.managers.values()) manager.onTakeOver?.(unitId, world);
  }

  takeOverBuilding(id: string): void {
    this.manualBuildings.set(id, null);
    for (const manager of this.managers.values()) manager.onBuildingTakeOver?.(id);
  }

  returnControl(unitId: string) {
    this.units.returnControl(unitId);
  }

  inheritTakeOvers(previous: FramePipeline): void {
    for (const id of previous.units.manualIds) this.units.takeOver(id);
    for (const id of previous.manualBuildings.keys()) this.takeOverBuilding(id);
  }

  authorizeBuilding(id: string, owner: string): void {
    if (this.manualBuildings.has(id)) this.manualBuildings.set(id, owner);
  }

  canControl(frame: ReadyFrame): boolean {
    return [...this.managers.values()].some(
      manager => manager.canControl?.(frame) ?? (manager.candidate && frame.canControl),
    );
  }

  failure(owner: string, intent: Intent, failure: CommandFailure) {
    return this.managers.get(owner)?.onFailure?.(intent, failure);
  }

  command(owner: string, intent: Intent, update: CommandUpdate): void {
    this.managers.get(owner)?.onCommand?.(intent, update);
  }

  get squadMemberships() {
    return [...this.managers.values()].flatMap(manager => manager.squadMemberships?.() ?? []);
  }

  step(
    frame: ReadyFrame,
    mode: FrameContext['mode'],
    currentFrame: () => ReadyFrame | undefined,
    publish: () => void,
  ): void {
    const { sequence } = frame.world;
    if (sequence === this.processed) return;
    this.processed = sequence;
    frame = { ...frame, world: { ...frame.world, movements: this.commands.moves.snapshot() } };
    const generation = ++this.generation;
    const waiting = new Set<string>();
    const failed = new Set<string>();

    const dispatch = () => {
      const current = currentFrame();
      if (current && mode === 'control') this.dispatch(current, waiting, failed);
    };

    for (const [id, manager] of this.managers) {
      const defer: FrameContext['defer'] = (work, accept, reject) => {
        if (waiting.has(id)) throw new Error('Multiple pending evaluations for manager: ' + id);
        waiting.add(id);
        const settle = (apply: () => void) => {
          if (this.generation !== generation || !currentFrame()) return;
          waiting.delete(id);
          apply();
          dispatch();
          publish();
        };
        void work.then(
          value => settle(() => accept(value)),
          error =>
            settle(() => {
              failed.add(id);
              reject(error);
            }),
        );
      };
      const canSubmit = (intent: Intent) =>
        this.commands.available(id, intent, frame) &&
        (!('buildingId' in intent) ||
          !this.manualBuildings.has(intent.buildingId) ||
          this.manualBuildings.get(intent.buildingId) === id);
      manager.onFrame?.({
        frame,
        mode,
        units: this.units.forTask(id, frame.world),
        observations: this.observations,
        canSubmit,
        defer,
        inFlight: this.commands.pendingProduction(frame.world),
        manualUnits: id === 'external-bot' ? this.units.manualIds : undefined,
        blockedTargets: id === 'external-bot' ? this.commands.externalReservations() : undefined,
      });
    }
    dispatch();
  }

  private dispatch(frame: ReadyFrame, waiting: ReadonlySet<string>, failed: ReadonlySet<string>): void {
    const candidates: Record<string, Intent> = Object.create(null);
    for (const [id, manager] of this.managers) {
      if (failed.has(id) || waiting.has(id) || manager.canControl?.(frame) === false) continue;
      const intent = manager.candidate?.(frame);
      if (!intent || !this.commands.available(id, intent, frame)) continue;
      if ('unitId' in intent && !this.units.owns(id, intent.unitId)) continue;
      if (
        'buildingId' in intent &&
        this.manualBuildings.has(intent.buildingId) &&
        this.manualBuildings.get(intent.buildingId) !== id
      )
        continue;
      candidates[id] = intent;
    }
    const id = this.choose(candidates, waiting);
    if (id && candidates[id] && !this.commands.dispatch(id, candidates[id], frame)) {
      this.managers.get(id)?.onSkipped?.(candidates[id]);
    }
  }

  private choose(candidates: IntentCandidates, waiting: ReadonlySet<string>): string | undefined {
    if (this.policies.chooseAction) {
      if (!waiting.size) return this.policies.chooseAction(candidates, this.phase());
      return;
    }
    const order = this.policies.actionOrder?.(candidates, this.phase(), this.observations) ?? this.managers.keys();
    for (const id of order) {
      if (waiting.has(id)) return;
      if (candidates[id]) return id;
    }
  }
}
