import type {
  ScriptActivation,
  ScriptActivationResult,
  ScriptPreview,
  ScriptPreviewDecision,
} from '../strategy-script';
import { CommandExecutor, type AgentCommandObserver } from './command-executor';
import type {
  AgentMode,
  AgentStatus,
  Frame,
  OpeningPlan,
  SessionBoundary,
  StrategyProfile,
  SubmitIntent,
} from './contracts';
import type { PreparedScript } from './managers/reinforcement-script-manager';
import { StrategyManager } from './managers/strategy-manager';
import { createMatch } from './match';
import { productionInput } from './production-planner';

type MatchSession = ReturnType<typeof createMatch>;

export class AgentRuntime {
  private frame: Frame = { matchId: null, world: null, reason: 'disconnected' };
  private mode: AgentMode = 'paused';
  private defaultSession?: MatchSession;
  private assaultSession?: MatchSession;
  private managedStrategies?: StrategyManager;
  private managedBotName?: string;
  private previousSession?: MatchSession;
  private usingAssault = false;
  private readonly commands: CommandExecutor;
  private published?: AgentStatus;

  constructor(
    private readonly strategies: StrategyManager,
    submit: SubmitIntent,
    private readonly onChange: (status: AgentStatus) => void,
    now: () => number = Date.now,
    onCommand?: AgentCommandObserver,
    private readonly defaultScript?: () => PreparedScript | null,
    private readonly assaultStrategyId?: string,
  ) {
    this.commands = new CommandExecutor(
      submit,
      () => this.frame.world,
      (owner, intent, failure) => {
        for (const session of this.sessions) {
          if (
            session.pipeline.failure(owner, intent, failure) === 'observe' &&
            this.mode === 'control' &&
            session === this.session
          ) {
            this.mode = 'observe';
            session.pipeline.invalidate();
          }
        }
      },
      () => this.publish(),
      now,
      (intent, update, owner) => {
        for (const session of this.sessions) {
          if (session.matchId !== intent.matchId) continue;
          session.buildings.record(intent, update);
          session.pipeline.command(owner, intent, update);
        }
        onCommand?.(intent, update);
      },
    );
  }

  private get session(): MatchSession | undefined {
    return this.usingAssault ? this.assaultSession : this.defaultSession;
  }

  private get sessions(): MatchSession[] {
    return [this.defaultSession, this.assaultSession].filter((session): session is MatchSession => !!session);
  }

  get squadMembership() {
    const session = this.session;
    return session
      ? {
          matchId: session.matchId,
          squads: [...(session.defense?.memberships ?? []), ...session.pipeline.squadMemberships],
        }
      : null;
  }

  get status(): AgentStatus {
    const { frame, mode, session, commands } = this;
    const decision = mode !== 'paused' && frame.world ? session?.defense?.decision : undefined;
    let reason: AgentStatus['reason'];
    if (frame.world === null) reason = frame.reason;
    else if (mode === 'paused') reason = 'ready';
    else if (mode === 'control' && !frame.canControl && decision?.size) reason = 'command_unavailable';
    else if (!session?.defense) reason = 'running';
    else if (!decision?.size) reason = 'no_squad';
    else reason = decision.phase === 'hold' ? 'holding' : decision.phase;

    const progress = session?.scout?.progress;
    const active = progress?.active ?? false;
    return {
      mode,
      matchId: frame.matchId,
      strategy: session?.strategy ?? null,
      bot: session?.policies.bot
        ? { ...session.policies.bot }
        : this.managedBotName
          ? { name: this.managedBotName, actions: [], skipped: [], logs: [] }
          : undefined,
      reinforcementScript: session?.production?.script.status ?? null,
      canObserve: frame.world !== null && !session?.policies.bot?.error,
      canControl: this.canControl,
      assault: {
        active:
          this.usingAssault ||
          (!!this.assaultStrategyId && session?.strategy.id === this.assaultStrategyId && mode === 'control'),
        canStart: this.canStartAssault,
      },
      squadSize: decision?.size ?? 0,
      phase: decision?.phase ?? 'waiting',
      reason,
      nextAction: decision?.next?.action.type ?? null,
      targetPreview: frame.world && mode === 'observe' ? (session?.defense?.targetPreview ?? null) : null,
      opponents: frame.world ? (session?.opponents.reports() ?? []) : [],
      attackPlan: frame.world && mode === 'observe' ? (session?.attack?.plan ?? null) : null,
      command: session?.defense ? commands.squadCommand : null,
      reinforcement: session?.production
        ? session.production.status(frame, mode, commands.reinforcementCommand)
        : { enabled: false, canEnable: false, state: 'disabled', next: null, command: null },
      scouting: {
        active,
        state: active && (mode === 'paused' || !frame.world) ? 'paused' : (progress?.state ?? 'idle'),
        unitName: progress?.unitName ?? null,
        visited: progress?.visited ?? 0,
        waypointCount: progress?.waypointCount ?? 0,
        returnReason: progress?.returnReason ?? null,
        canStart: !!session?.scout && frame.world !== null && frame.canControl && !commands.unitBusy('scout'),
      },
      opening: session?.opening
        ? session.opening.status(frame, mode, commands.openingCommand)
        : { canConfigure: false, configured: false, yards: [], steps: [], state: 'idle', kind: null, command: null },
    };
  }

  /** Switch the decision process while keeping in-flight command confirmation for this match. */
  selectBot(profile: StrategyProfile | undefined, frame: Frame, name?: string): AgentStatus {
    this.previousSession = this.session ?? this.previousSession;
    this.mode = 'paused';
    for (const session of this.sessions) session.pipeline.end();
    this.defaultSession = this.assaultSession = undefined;
    this.usingAssault = false;
    this.managedStrategies = profile ? new StrategyManager([profile], profile.id) : undefined;
    this.managedBotName = profile ? (name ?? profile.id) : undefined;
    this.receive(frame);
    return this.status;
  }

  close(): void {
    this.update({ matchId: null, world: null, reason: 'not_in_match' }, true);
  }

  receive(frame: Frame, autoControl = false): void {
    this.update(frame, false, autoControl);
  }

  private update(frame: Frame, closing: boolean, autoControl = false): void {
    if (frame.world && frame.matchId !== frame.world.matchId) return;
    if (
      this.previousSession &&
      frame.matchId !== this.previousSession.matchId &&
      (frame.world || frame.reason !== 'disconnected')
    ) {
      this.previousSession = undefined;
      if (!this.session) this.commands.reset();
    }
    if (this.session && frame.matchId !== this.session.matchId && (frame.world || frame.reason !== 'disconnected')) {
      this.mode = 'paused';
      const boundary: SessionBoundary | undefined = closing
        ? undefined
        : !frame.world && frame.interruption
          ? { type: 'match_interrupted', reason: frame.interruption }
          : { type: 'match_end', reason: frame.matchId ? 'match_changed' : 'left_match' };
      for (const session of this.sessions) session.pipeline.end(boundary);
      this.defaultSession = this.assaultSession = undefined;
      this.usingAssault = false;
      this.commands.reset();
    }

    const existing = this.session;
    if (frame.world) {
      const {
        matchId,
        world: { sequence },
      } = frame;
      if (this.session && sequence < this.session.lastSequence) return;
      if (!this.defaultSession) {
        this.defaultSession = createMatch(
          matchId,
          sequence,
          this.managedStrategies ?? this.strategies,
          this.commands,
          this.defaultScript,
        );
        if (this.previousSession?.matchId === matchId)
          this.defaultSession.pipeline.inheritTakeOvers(this.previousSession.pipeline);
        this.previousSession = undefined;
        if (this.defaultSession.policies.bot) this.mode = 'observe';
      }
    }
    if (!frame.world) this.session?.pipeline.invalidate();
    this.frame = frame;
    if (autoControl && this.mode === 'observe' && this.session?.policies.bot && this.canControl) {
      // A grant can arrive while an earlier preview of this same sample is pending.
      if (existing) {
        existing.pipeline.invalidate('运行模式已切换');
        existing.pipeline.resume(true);
      }
      this.mode = 'control';
    }
    this.commands.reconcile();
    if (frame.world) {
      for (const session of this.sessions) {
        session.lastSequence = frame.world.sequence;
        session.pipeline.observe(frame);
        session.production?.script.apply(frame.world.sequence, this.commands.productionBusy);
      }
    }
    this.advance();
    this.publish();
  }

  setAssault(enabled: boolean, matchId: string | null): AgentStatus {
    const { frame, defaultSession, assaultStrategyId } = this;
    if (!defaultSession || !assaultStrategyId) return this.status;
    if (matchId !== defaultSession.matchId && (enabled || matchId !== null || frame.matchId !== null))
      return this.status;
    if (!enabled) {
      if (defaultSession.strategy.id === assaultStrategyId) return this.setMode('paused', matchId);
      if (!this.usingAssault) return this.status;
      this.assaultSession?.pipeline.invalidate();
      this.usingAssault = false;
      this.mode = 'paused';
      this.publish();
      return this.status;
    }
    if (!frame.world || frame.matchId !== matchId || !this.canStartAssault) return this.status;
    if (defaultSession.strategy.id === assaultStrategyId || this.usingAssault) return this.setMode('control', matchId);

    defaultSession.pipeline.invalidate();
    this.assaultSession ??= createMatch(
      frame.matchId,
      frame.world.sequence,
      this.strategies,
      this.commands,
      this.defaultScript,
      assaultStrategyId,
    );
    const { pipeline } = this.assaultSession;
    pipeline.observe(frame);
    pipeline.resume();
    pipeline.inheritTakeOvers(defaultSession.pipeline);
    this.usingAssault = true;
    this.mode = 'control';
    this.advance();
    this.publish();
    return this.status;
  }

  setMode(mode: AgentMode, matchId: string | null): AgentStatus {
    if (mode === 'paused') {
      if (this.session && this.mode !== mode) this.session.pipeline.invalidate('已暂停');
      this.mode = mode;
      this.publish();
      return this.status;
    }
    const { frame, session } = this;
    if (
      !session ||
      session.policies.bot?.error ||
      !frame.world ||
      frame.matchId !== matchId ||
      (mode === 'control' && !this.canControl)
    )
      return this.status;
    if (this.mode !== mode) {
      session.pipeline.invalidate('运行模式已切换');
      if (this.mode === 'paused') {
        session.pipeline.resume(!!session.policies.bot);
        if (!this.commands.unitBusy('squad')) this.commands.squadCommand = null;
      }
      this.mode = mode;
      this.advance();
      this.publish();
    }
    return this.status;
  }

  setReinforcements(enabled: boolean, matchId: string | null): AgentStatus {
    const { frame, session } = this;
    if (!session?.production || !this.isCurrentMatch(matchId) || session.production.enabled === enabled)
      return this.status;
    if (enabled && (!frame.world || !frame.canTrain)) return this.status;
    session.production.setEnabled(enabled);
    if (enabled && !this.commands.productionBusy) this.commands.reinforcementCommand = null;
    this.publish();
    return this.status;
  }

  setScouting(enabled: boolean, matchId: string | null): AgentStatus {
    const { frame, session } = this;
    if (!session?.scout || !this.isCurrentMatch(matchId) || session.scout.active === enabled) return this.status;
    if (enabled) {
      if (!frame.world || !frame.canControl || this.commands.unitBusy('scout')) return this.status;
      session.scout.start();
    } else {
      session.scout.stop('stopped');
    }
    this.publish();
    return this.status;
  }

  setOpening(plan: OpeningPlan | null, matchId: string | null): AgentStatus {
    const { frame, session } = this;
    if (!session?.opening || !this.isCurrentMatch(matchId)) return this.status;
    if (plan) {
      if (!frame.world || !session.opening.configure(plan, frame)) return this.status;
      session.pipeline.authorizeBuilding(plan.yardId, 'construction');
    } else {
      session.opening.clear();
    }
    this.commands.openingCommand = null;
    this.publish();
    return this.status;
  }

  takeOverProduction(matchId: string, buildingId: string): void {
    if (this.session?.matchId !== matchId && this.previousSession?.matchId !== matchId) return;
    for (const session of this.sessions) session.pipeline.takeOverBuilding(buildingId);
    this.previousSession?.pipeline.takeOverBuilding(buildingId);
    this.publish();
  }

  takeOver(matchId: string, unitId: string): void {
    const { session, frame } = this;
    if (session?.matchId !== matchId && this.previousSession?.matchId !== matchId) return;
    for (const current of this.sessions) current.pipeline.takeOver(unitId, frame.world);
    this.previousSession?.pipeline.takeOver(unitId, frame.world);
    this.publish();
  }

  returnControl(matchId: string, unitId: string): void {
    for (const session of this.sessions) {
      if (session.matchId === matchId) session.pipeline.returnControl(unitId);
    }
    if (this.previousSession?.matchId === matchId) this.previousSession.pipeline.returnControl(unitId);
  }

  setReinforcementScript(request: ScriptActivation, target: PreparedScript | null): ScriptActivationResult {
    const session = this.session;
    if (!session?.production || request.matchId !== session.matchId || this.frame.matchId !== session.matchId) {
      return { ok: false, reason: '对局已切换或暂不可用' };
    }
    const { script } = session.production;
    if (request.revision !== script.status.revision) return { ok: false, reason: '补员脚本状态已更新，请重试' };
    if (request.action === 'activate' && (!target || target.ref.id !== request.versionId)) {
      return { ok: false, reason: '找不到可用的脚本版本' };
    }
    script.request(request.action, request.action === 'activate' ? target : null, session.lastSequence);
    this.publish();
    return { ok: true };
  }

  async previewReinforcement(matchId: string, run: PreparedScript['preview']): Promise<ScriptPreview> {
    const { session, frame } = this;
    if (!session?.production || !frame.world || frame.matchId !== matchId)
      return { ok: false, reason: '等待当前对局的有效快照和补员任务' };
    const { world } = frame;
    const { production, policies } = session;
    const { script } = production;
    const active = script.active;
    try {
      const input = productionInput(world);
      const [currentGoal, draftGoal] = await Promise.all([
        active ? active.preview(input) : (policies.productionGoal ?? null),
        run(input),
      ]);
      if (this.session !== session || this.frame.world?.sequence !== world.sequence || script.active !== active) {
        return { ok: false, reason: '试跑期间对局快照或脚本已更新，请重试' };
      }
      const compare = (goal: ScriptPreviewDecision['goal'], useBuiltin: boolean): ScriptPreviewDecision => {
        const plan = production.preview(world, useBuiltin ? undefined : goal);
        return {
          goal,
          state: plan.state,
          next: plan.state === 'ready' ? plan.intent.action.kind : null,
          buildingId: plan.state === 'ready' ? plan.intent.buildingId : undefined,
        };
      };
      return {
        ok: true,
        sequence: world.sequence,
        active: active?.ref ?? null,
        current: compare(currentGoal, !active),
        draft: compare(draftGoal, false),
      };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : '脚本试跑失败' };
    }
  }

  private isCurrentMatch(matchId: string | null): boolean {
    return this.session?.matchId === matchId || (matchId === null && !this.frame.world);
  }

  private advance(): void {
    const { frame, mode, session } = this;
    if (!frame.world || !session || mode === 'paused') return;
    session.pipeline.step(
      frame,
      mode,
      () => {
        const current = this.frame;
        if (
          this.session === session &&
          this.mode === mode &&
          current.world &&
          current.world.sequence === frame.world.sequence
        )
          return current;
      },
      () => this.publish(),
    );
  }

  private get canControl(): boolean {
    const { frame, session } = this;
    return !!frame.world && !!session?.pipeline.canControl(frame);
  }

  private get canStartAssault(): boolean {
    const { frame, assaultStrategyId } = this;
    return (
      !this.managedStrategies &&
      !!frame.world &&
      !!assaultStrategyId &&
      this.strategies.has(assaultStrategyId) &&
      (frame.canControl || frame.canTrain)
    );
  }

  private publish(): void {
    if (this.session?.policies.bot?.error) this.mode = 'paused';
    const status = this.status;
    if (JSON.stringify(status) === JSON.stringify(this.published)) return;
    this.published = status;
    this.onChange(status);
  }
}
