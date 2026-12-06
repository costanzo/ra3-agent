import type { ScriptActivation, ScriptActivationResult, ScriptPreview, ScriptPreviewDecision } from '../../../strategy-script';
import { CommandExecutor, type AgentCommandObserver } from './command-executor';
import type { AgentMode, AgentStatus, CommandFailure, Frame, Intent, IntentCandidates, OpeningPlan,
  ScoutIntent, StrategyPolicies, SubmitIntent } from './contracts';
import { ProductionManager } from './managers/production-manager';
import { ReinforcementScript, type PreparedScript } from './managers/reinforcement-script';
import { ScoutPatrol } from './managers/scout';
import { StrategyManager } from './managers/strategy-manager';
import { UnitAssignments } from './managers/unit-assignments';
import { productionInput } from './production-planner';

interface MatchSession {
  matchId: string;
  lastSequence: number;
  processedSequence?: number;
  decision: number;
  strategy: NonNullable<AgentStatus['strategy']>;
  policies: StrategyPolicies;
  assignments: UnitAssignments;
  production: ProductionManager;
  script: ReinforcementScript;
  scout: ScoutPatrol;
}

export class AgentRuntime {
  private frame: Frame = { matchId: null, world: null, reason: 'disconnected' };
  private mode: AgentMode = 'paused';
  private session?: MatchSession;
  private readonly commands: CommandExecutor;
  private published?: AgentStatus;

  constructor(
    private readonly strategies: StrategyManager,
    submit: SubmitIntent,
    private readonly onChange: (status: AgentStatus) => void,
    now: () => number = Date.now,
    onCommand?: AgentCommandObserver,
    private readonly defaultScript?: () => PreparedScript | null,
  ) {
    this.commands = new CommandExecutor(submit, () => this.frame.world,
      (intent, failure) => this.commandFailed(intent, failure), () => this.publish(), now, onCommand);
  }

  get squadMembership(): { matchId: string; memberIds: readonly string[] } | null {
    const session = this.session;
    return session ? { matchId: session.matchId, memberIds: session.assignments.memberIds } : null;
  }

  get status(): AgentStatus {
    const { frame, mode, session, commands } = this;
    const decision = mode !== 'paused' && frame.world ? session?.assignments.decision : undefined;
    let reason: AgentStatus['reason'];
    if (frame.world === null) reason = frame.reason;
    else if (mode === 'paused') reason = 'ready';
    else if (mode === 'control' && !frame.canControl && decision?.size) reason = 'command_unavailable';
    else if (!decision?.size) reason = 'no_squad';
    else reason = decision.phase === 'hold' ? 'holding' : decision.phase;

    const progress = session?.scout.progress;
    const active = progress?.active ?? false;
    return {
      mode,
      matchId: frame.matchId,
      strategy: session?.strategy ?? null,
      reinforcementScript: session?.script.status ?? null,
      canObserve: frame.world !== null,
      canControl: this.canControl,
      squadSize: decision?.size ?? 0,
      phase: decision?.phase ?? 'waiting',
      reason,
      nextAction: decision?.next?.action.type ?? null,
      command: commands.squadCommand,
      reinforcement: session?.production.reinforcementStatus(frame, mode, commands.busy('production'), commands.reinforcementCommand,
        frame.world ? session.script.plan(frame.world.sequence) : undefined)
        ?? { enabled: false, canEnable: false, state: 'disabled', next: null, command: null },
      scouting: {
        active,
        state: active && (mode === 'paused' || !frame.world) ? 'paused' : progress?.state ?? 'idle',
        unitName: progress?.unitName ?? null,
        visited: progress?.visited ?? 0,
        waypointCount: progress?.waypointCount ?? 0,
        returnReason: progress?.returnReason ?? null,
        canStart: frame.world !== null && frame.canControl && !commands.busy('scout'),
      },
      opening: session?.production.openingStatus(frame, mode, commands.openingPending, commands.openingCommand)
        ?? { canConfigure: false, configured: false, yards: [], steps: [], state: 'idle', kind: null, command: null },
    };
  }

  receive(frame: Frame): void {
    if (frame.world && frame.matchId !== frame.world.matchId) return;
    if (this.session && frame.matchId !== this.session.matchId && (frame.world || frame.reason !== 'disconnected')) {
      this.mode = 'paused';
      this.session = undefined;
      this.commands.reset();
    }

    if (frame.world) {
      const { matchId, world: { sequence } } = frame;
      if (this.session && sequence < this.session.lastSequence) return;
      this.session ??= this.startMatch(matchId, sequence);
      this.session.lastSequence = sequence;
    }
    this.frame = frame;
    this.commands.reconcile();
    if (frame.world) this.session?.script.apply(frame.world.sequence, this.commands.busy('production'));
    this.advance();
    this.publish();
  }

  setMode(mode: AgentMode, matchId: string | null): AgentStatus {
    if (mode === 'paused') {
      if (this.session && this.mode !== mode) this.session.decision++;
      this.mode = mode;
      this.publish();
      return this.status;
    }
    const { frame, session } = this;
    if (!session || !frame.world || frame.matchId !== matchId || (mode === 'control' && !this.canControl)) return this.status;
    if (this.mode !== mode) {
      session.decision++;
      if (this.mode === 'paused') {
        session.assignments = new UnitAssignments(session.policies.squad);
        session.processedSequence = undefined;
        if (!this.commands.busy('squad')) this.commands.squadCommand = null;
      }
      this.mode = mode;
      this.advance();
      this.publish();
    }
    return this.status;
  }

  setReinforcements(enabled: boolean, matchId: string | null): AgentStatus {
    const { frame, session } = this;
    if (!session || !this.isCurrentMatch(matchId) || session.production.enabled === enabled) return this.status;
    if (enabled && (!frame.world || !frame.canTrain)) return this.status;
    session.production.setEnabled(enabled);
    if (enabled && !this.commands.busy('production')) this.commands.reinforcementCommand = null;
    this.publish();
    return this.status;
  }

  setScouting(enabled: boolean, matchId: string | null): AgentStatus {
    const { frame, session } = this;
    if (!session || !this.isCurrentMatch(matchId) || session.scout.active === enabled) return this.status;
    if (enabled) {
      if (!frame.world || !frame.canControl || this.commands.busy('scout')) return this.status;
      session.scout.start();
    } else {
      session.scout.stop('stopped');
    }
    this.publish();
    return this.status;
  }

  setOpening(plan: OpeningPlan | null, matchId: string | null): AgentStatus {
    const { frame, session } = this;
    if (!session || !this.isCurrentMatch(matchId)) return this.status;
    if (plan) {
      if (!frame.world || this.commands.openingPending || !session.production.configure(plan, frame)) return this.status;
    } else {
      session.production.clearOpening();
    }
    this.commands.openingCommand = null;
    this.publish();
    return this.status;
  }

  takeOverProduction(matchId: string, buildingId: string): void {
    if (this.session?.matchId !== matchId) return;
    this.session.production.takeOver(buildingId);
    this.publish();
  }

  takeOver(matchId: string, unitId: string): void {
    const { session, frame } = this;
    if (!session || session.matchId !== matchId) return;
    session.assignments.takeOver(unitId, frame.world);
    if (session.scout.assignedUnit === unitId) session.scout.stop('manual');
    this.publish();
  }

  setReinforcementScript(request: ScriptActivation, target: PreparedScript | null): ScriptActivationResult {
    const session = this.session;
    if (!session || request.matchId !== session.matchId || this.frame.matchId !== session.matchId) {
      return { ok: false, reason: '对局已切换或暂不可用' };
    }
    if (request.revision !== session.script.status.revision) return { ok: false, reason: '补员脚本状态已更新，请重试' };
    if (request.action === 'activate' && (!target || target.ref.id !== request.versionId)) {
      return { ok: false, reason: '找不到可用的脚本版本' };
    }
    session.script.request(request.action, request.action === 'activate' ? target : null, session.lastSequence);
    this.publish();
    return { ok: true };
  }

  async previewReinforcement(
    matchId: string, run: PreparedScript['preview'],
  ): Promise<ScriptPreview> {
    const { session, frame } = this;
    if (!session || !frame.world || frame.matchId !== matchId) return { ok: false, reason: '等待当前对局的有效快照' };
    const { world } = frame;
    const { script, production, policies } = session;
    const active = script.active;
    try {
      const input = productionInput(world);
      const [currentGoal, draftGoal] = await Promise.all([
        active ? active.preview(input) : policies.productionGoal ?? null, run(input),
      ]);
      if (this.session !== session || this.frame.world?.sequence !== world.sequence || script.active !== active) {
        return { ok: false, reason: '试跑期间对局快照或脚本已更新，请重试' };
      }
      const compare = (goal: ScriptPreviewDecision['goal'], useBuiltin: boolean): ScriptPreviewDecision => {
        const plan = production.preview(world, useBuiltin ? undefined : goal);
        return { goal, state: plan.state, next: plan.state === 'ready' ? plan.intent.action.kind : null,
          buildingId: plan.state === 'ready' ? plan.intent.buildingId : undefined };
      };
      return { ok: true, sequence: world.sequence, active: active?.ref ?? null,
        current: compare(currentGoal, !active), draft: compare(draftGoal, false) };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : '脚本试跑失败' };
    }
  }

  private startMatch(matchId: string, sequence: number): MatchSession {
    const { strategy, policies } = this.strategies.startMatch(matchId);
    return {
      matchId, lastSequence: sequence, strategy, policies, decision: 0,
      assignments: new UnitAssignments(policies.squad),
      production: new ProductionManager(policies.opening, policies.production),
      script: new ReinforcementScript(this.defaultScript?.() ?? null),
      scout: new ScoutPatrol(policies.scout),
    };
  }

  private isCurrentMatch(matchId: string | null): boolean {
    return this.session?.matchId === matchId || (matchId === null && !this.frame.world);
  }

  private advance(): void {
    const { frame, session, commands } = this;
    const { world } = frame;
    if (!world || !session || this.mode === 'paused' || session.processedSequence === world.sequence) return;
    session.processedSequence = world.sequence;

    const { assignments, scout, production, script } = session;
    assignments.step(world, production.enabled, scout.assignedUnit ?? commands.pendingUnit('scout'));
    const scoutIntent = scout.step(world, assignments.reservedForScout(commands.pendingUnit('squad')));
    if (!commands.openingPending) production.stepOpening(world);

    const token = ++session.decision;
    const mode = this.mode;
    const active = script.active;
    const plan = production.plan(frame, mode, commands.busy('production'), script.plan(world.sequence));
    if (!active || plan.state !== 'script_evaluating') {
      this.dispatchFrame(session, scoutIntent, false);
      return;
    }
    const revision = script.status.revision;
    const stillCurrent = () => this.session === session && this.frame.world?.sequence === world.sequence
      && session.decision === token && this.mode === mode;
    const input = productionInput(world);
    void active.evaluate(input).then(goal => {
      if (!stillCurrent()) return;
      script.accept(world.sequence, revision, goal);
      this.dispatchFrame(session, scoutIntent, false);
      this.publish();
    }, error => {
      if (!stillCurrent()) return;
      const failed = script.fail(revision, error instanceof Error ? error.message : '脚本运行失败');
      this.dispatchFrame(session, scoutIntent, failed);
      this.publish();
    });
  }

  private dispatchFrame(session: MatchSession, scoutIntent: ScoutIntent | undefined, skipReinforcement: boolean): void {
    const { frame, commands } = this;
    if (!frame.world || this.mode !== 'control') return;
    const { assignments, production, scout, script } = session;
    const decision = assignments.decision;
    if (!decision) return;
    const productionBusy = commands.busy('production');
    const plan = skipReinforcement ? null : production.plan(frame, this.mode, productionBusy, script.plan(frame.world.sequence));
    const candidates: IntentCandidates = {
      squad: frame.canControl && !commands.busy('squad') ? decision.next ?? undefined : undefined,
      scout: frame.canControl && !commands.busy('scout') && scoutIntent?.unitId === scout.assignedUnit ? scoutIntent : undefined,
      construction: frame.canBuild && !productionBusy ? production.openingIntent : undefined,
      reinforcement: plan?.state === 'ready' ? plan.intent : undefined,
    };
    const selected = session.policies.chooseAction(candidates, decision.phase);
    const intent = selected && candidates[selected];
    if (intent) commands.dispatch(intent, frame);
  }

  private commandFailed(intent: Intent, failure: CommandFailure): void {
    const { session } = this;
    if (!session || intent.matchId !== session.matchId) return;
    if ('buildingId' in intent) {
      session.production.commandFailed(intent, failure);
    } else if (intent.reason === 'scout_patrol' || intent.reason === 'scout_return') {
      if (session.scout.assignedUnit === intent.unitId) session.scout.stop('blocked');
    } else {
      session.assignments.block(intent.unitId);
      if (failure === 'unavailable') this.mode = 'observe';
    }
  }

  private get canControl(): boolean {
    const { frame, session } = this;
    return !!frame.world && (frame.canControl || (frame.canTrain && session?.production.enabled === true)
      || (frame.canBuild && session?.production.activeOpening === true));
  }

  private publish(): void {
    const status = this.status;
    if (JSON.stringify(status) === JSON.stringify(this.published)) return;
    this.published = status;
    this.onChange(status);
  }
}
