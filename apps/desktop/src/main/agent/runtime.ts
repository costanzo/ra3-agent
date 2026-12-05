import type { AgentMode, AgentStatus, CommandState, OpeningStatus, ReinforcementStatus, ScoutingStatus } from '../../agent-api';
import type { OpeningPlan } from '../../opening-plan';
import { commandLane, observedEffect, trackCommand, type CommandLane, type Intent, type PendingCommand, type Submission } from './commands';
import { assessCombat, type CombatEvaluator } from './combat-evaluator';
import { planReinforcements, type ProductionPlanner } from './production';
import { ScoutPatrol } from './scout';
import { OpeningRun } from './opening';
import { decideSquad, selectSquad, updateSquad, type SquadMember } from './squad';
import type { Frame, WorldView } from './world';

interface ReinforcementSession {
  enabled: boolean;
  manual: Set<string>;
  rejected: Set<string>;
  suspended?: 'unknown' | 'unavailable';
}

interface MatchSession {
  matchId: string;
  lastSequence: number;
  members?: SquadMember[];
  manualUnits: Set<string>;
  blocked: Set<string>;
  retreatUntil: number;
  decision?: ReturnType<typeof decideSquad>;
  reinforcement: ReinforcementSession;
  scouting: ScoutPatrol;
  opening?: OpeningRun;
}

function startSession(matchId: string, previous?: MatchSession): MatchSession {
  return {
    matchId, lastSequence: 0, manualUnits: new Set(), blocked: new Set(), retreatUntil: 0,
    reinforcement: previous?.reinforcement ?? { enabled: false, manual: new Set(), rejected: new Set() },
    scouting: previous?.scouting ?? new ScoutPatrol(),
    opening: previous?.opening,
  };
}

export class AgentRuntime {
  private frame: Frame = { matchId: null, world: null, reason: 'disconnected' };
  private mode: AgentMode = 'paused';
  private session?: MatchSession;
  private pending = new Map<CommandLane, PendingCommand>();
  private command: AgentStatus['command'] = null;
  private productionCommand: ReinforcementStatus['command'] = null;
  private openingCommand: OpeningStatus['command'] = null;
  private published?: AgentStatus;

  constructor(
    private readonly send: (intent: Intent) => Promise<Submission> | undefined,
    private readonly onChange: (status: AgentStatus) => void,
    private readonly now: () => number = Date.now,
    private readonly evaluateCombat: CombatEvaluator = assessCombat,
    private readonly planProduction: ProductionPlanner = planReinforcements,
  ) {}

  get status(): AgentStatus {
    const { frame, mode, session } = this;
    const active = mode !== 'paused';
    const decision = active && frame.world ? session?.decision : undefined;
    let reason: AgentStatus['reason'];
    if (frame.world === null) reason = frame.reason;
    else if (mode === 'paused') reason = 'ready';
    else if (mode === 'control' && !frame.canControl && decision?.size) reason = 'command_unavailable';
    else if (!decision?.size) reason = 'no_squad';
    else reason = decision.phase === 'hold' ? 'holding' : decision.phase;
    return {
      mode,
      matchId: frame.matchId,
      canObserve: frame.world !== null,
      canControl: this.canControl,
      squadSize: decision?.size ?? 0,
      phase: decision?.phase ?? 'waiting',
      reason,
      nextAction: decision?.next?.action.type ?? null,
      command: this.command,
      reinforcement: this.reinforcementStatus,
      scouting: this.scoutingStatus,
      opening: this.openingStatus,
    };
  }

  receive(frame: Frame): void {
    // The Bridge may repeat a snapshot for a sound update or omit it temporarily.
    if (frame.world && this.session?.matchId === frame.matchId && frame.world.sequence < this.session.lastSequence) return;
    this.frame = frame;
    if (this.session && frame.matchId !== this.session.matchId && (frame.world || frame.reason !== 'disconnected')) {
      this.endMatch();
    }
    this.reconcile();
    this.advance();
    this.publish();
  }

  setMode(mode: AgentMode, matchId: string | null): AgentStatus {
    if (mode === 'paused') {
      this.mode = mode;
      this.publish();
      return this.status;
    }
    const { frame } = this;
    if (!frame.world || frame.matchId !== matchId || (mode === 'control' && !this.canControl)) return this.status;
    if (this.mode !== mode) {
      if (this.mode === 'paused' || !this.session) {
        this.session = startSession(matchId, this.session);
        if (!this.pending.has('squad')) this.command = null;
      }
      this.mode = mode;
      this.advance();
      this.publish();
    }
    return this.status;
  }

  setReinforcements(enabled: boolean, matchId: string | null): AgentStatus {
    const { frame } = this;
    if (enabled) {
      if (!frame.world || frame.matchId !== matchId || !frame.canTrain) return this.status;
      this.session ??= startSession(frame.matchId);
    }
    if (!this.session || (this.session.matchId !== matchId && !(matchId === null && !frame.world))) return this.status;
    const reinforcement = this.session.reinforcement;
    if (reinforcement.enabled === enabled) return this.status;
    reinforcement.enabled = enabled;
    if (enabled) {
      reinforcement.suspended = undefined;
      reinforcement.rejected.clear();
      if (!this.pending.has('production')) this.productionCommand = null;
    }
    this.publish();
    return this.status;
  }

  setScouting(enabled: boolean, matchId: string | null): AgentStatus {
    const { frame } = this;
    if (enabled) {
      if (!frame.world || frame.matchId !== matchId || !frame.canControl || this.pending.has('scout')) return this.status;
      this.session ??= startSession(frame.matchId);
    }
    if (!this.session || (this.session.matchId !== matchId && !(matchId === null && !frame.world))) return this.status;
    const patrol = this.session.scouting;
    if (patrol.active !== enabled) {
      if (enabled) patrol.start();
      else patrol.stop('stopped');
      this.publish();
    }
    return this.status;
  }

  setOpening(plan: OpeningPlan | null, matchId: string | null): AgentStatus {
    const { frame } = this;
    if (plan) {
      if (!frame.world || frame.matchId !== matchId || !frame.world.construction?.yards.has(plan.yardId)
        || this.openingPending || this.session?.opening) return this.status;
      this.session ??= startSession(frame.matchId);
      this.session.opening = new OpeningRun(plan);
      this.session.opening.step(frame.world);
    } else {
      if (!this.session || (this.session.matchId !== matchId && !(matchId === null && !frame.world))) return this.status;
      this.session.opening = undefined;
    }
    this.openingCommand = null;
    this.publish();
    return this.status;
  }

  takeOverProduction(matchId: string, buildingId: string): void {
    if (this.session?.matchId !== matchId) return;
    this.session.reinforcement.manual.add(buildingId);
    if (this.session.opening?.plan.yardId === buildingId) this.session.opening.stop('manual');
    this.publish();
  }

  takeOver(matchId: string, unitId: string): void {
    const { session, frame } = this;
    if (!session || session.matchId !== matchId) return;
    session.manualUnits.add(unitId);
    if (session.scouting.assignedUnit === unitId) {
      session.scouting.stop('manual');
      this.publish();
      return;
    }
    if (!session.members?.some(member => member.id === unitId)) return;
    session.members = session.members.filter(member => member.id !== unitId);
    if (frame.world) {
      session.decision = decideSquad(frame.world, session.members, session.retreatUntil, session.blocked, this.evaluateCombat);
    }
    this.publish();
  }

  private advance(): void {
    const { frame, session } = this;
    const world = frame.world;
    if (!world || !session || session.matchId !== world.matchId || this.mode === 'paused'
      || world.sequence <= session.lastSequence) return;
    const reserved = new Set(session.manualUnits);
    if (session.scouting.assignedUnit) reserved.add(session.scouting.assignedUnit);
    const members = session.members
      ? updateSquad(world, session.members, reserved, session.reinforcement.enabled)
      : selectSquad(world, reserved);
    if (members.length) session.members = members;
    session.lastSequence = world.sequence;
    const decision = decideSquad(world, members, session.retreatUntil, session.blocked, this.evaluateCombat);
    session.retreatUntil = decision.retreatUntil;
    session.decision = decision;
    for (const member of members) reserved.add(member.id);
    const scout = session.scouting.step(world, reserved);
    const opening = this.openingPending ? undefined : session.opening?.step(world);
    if (this.mode !== 'control') return;
    const squad = frame.canControl && !this.pending.has('squad') ? decision.next : null;
    const production = this.getProductionPlan(world);
    const train = production.state === 'ready' ? production.intent : null;
    const construct = frame.canBuild && !this.pending.has('production') ? opening?.intent : undefined;
    const availableScout = frame.canControl && !this.pending.has('scout') ? scout : undefined;
    const returnScout = availableScout?.reason === 'scout_return' ? availableScout : undefined;
    const intent = decision.phase === 'retreat' ? squad ?? returnScout : returnScout ?? construct ?? train ?? squad ?? availableScout;
    if (!intent) return;
    const pending = trackCommand(intent, world);
    if (!pending) return;
    const result = this.send(intent);
    if (!result) return;

    const lane = commandLane(intent);
    this.pending.set(lane, pending);
    this.setCommand(intent, 'sending');
    void result.then(
      outcome => this.receiveResult(lane, pending, outcome),
      () => this.receiveResult(lane, pending, { kind: 'unknown' }),
    );
  }

  private receiveResult(lane: CommandLane, pending: PendingCommand, outcome: Submission): void {
    if (this.pending.get(lane) !== pending) return;
    pending.receipt = { result: outcome, receivedAt: this.now() };
    if (outcome.kind === 'busy') {
      this.pending.delete(lane);
      this.setCommand(pending.intent, null);
    } else if (outcome.kind === 'rejected' || outcome.kind === 'unavailable') {
      this.finishCommand(lane, pending, outcome.kind);
    } else {
      this.setCommand(pending.intent, outcome.kind);
      this.reconcile();
    }
    this.publish();
  }

  private reconcile(): void {
    const now = this.now();
    for (const [lane, pending] of this.pending) {
      const outcome = observedEffect(pending, this.frame.world, now);
      if (outcome) this.finishCommand(lane, pending, outcome);
    }
  }

  private finishCommand(lane: CommandLane, pending: PendingCommand, outcome: 'observed' | 'unknown' | 'rejected' | 'unavailable'): void {
    this.pending.delete(lane);
    const { intent } = pending;
    this.setCommand(intent, outcome === 'unavailable' ? 'rejected' : outcome);
    if (!this.session || outcome === 'observed') return;
    if ('buildingId' in intent) {
      if (intent.action.type !== 'train') this.session.opening?.stop(outcome);
      else if (outcome === 'rejected') this.session.reinforcement.rejected.add(intent.buildingId);
      else this.session.reinforcement.suspended = outcome;
    } else if (lane === 'scout') {
      if (this.session.scouting.assignedUnit === intent.unitId) this.session.scouting.stop('blocked');
    } else {
      this.session.blocked.add(intent.unitId);
      if (outcome === 'unavailable') this.mode = 'observe';
    }
  }

  private setCommand(intent: Intent, state: CommandState | null): void {
    if ('buildingId' in intent) {
      if (intent.action.type === 'train') this.productionCommand = state ? { unit: intent.action.kind, state } : null;
      else this.openingCommand = state ? { action: intent.action.type, state } : null;
    } else if (commandLane(intent) === 'squad') {
      this.command = state ? { action: intent.action.type, state } : null;
    }
  }

  private get canControl(): boolean {
    const { frame, session } = this;
    return !!frame.world && (frame.canControl || (frame.canTrain && session?.reinforcement.enabled === true)
      || (frame.canBuild && session?.opening?.active === true));
  }

  private get openingPending(): boolean {
    const action = this.pending.get('production')?.intent.action.type;
    return action === 'build' || action === 'place';
  }

  private get openingStatus(): OpeningStatus {
    const opening = this.session?.opening;
    const yards = [...(this.frame.world?.construction?.yards.values() ?? [])].map(({ id, position }) => ({ id, position }));
    return {
      canConfigure: yards.length > 0 && !this.openingPending,
      configured: !!opening,
      yards,
      state: opening?.active && (this.mode === 'paused' || !this.frame.world) ? 'paused' : opening?.decision.state ?? 'idle',
      kind: opening?.decision.kind ?? null,
      command: opening ? this.openingCommand : null,
    };
  }

  private get reinforcementStatus(): ReinforcementStatus {
    const plan = this.getProductionPlan(this.frame.world);
    return {
      enabled: this.session?.reinforcement.enabled ?? false,
      canEnable: this.frame.world !== null && this.frame.canTrain,
      state: plan.state,
      next: plan.state === 'ready' ? plan.intent.action.kind : null,
      command: this.productionCommand,
    };
  }

  private get scoutingStatus(): ScoutingStatus {
    const patrol = this.session?.scouting.progress;
    const active = patrol?.active ?? false;
    return {
      active,
      state: active && (this.mode === 'paused' || !this.frame.world) ? 'paused' : patrol?.state ?? 'idle',
      unitName: patrol?.unitName ?? null,
      visited: patrol?.visited ?? 0,
      returnReason: patrol?.returnReason ?? null,
      canStart: this.frame.world !== null && this.frame.canControl && !this.pending.has('scout'),
    };
  }

  private getProductionPlan(world: WorldView | null) {
    const reinforcement = this.session?.reinforcement;
    if (!reinforcement?.enabled) return { state: 'disabled' } as const;
    if (this.mode === 'paused' || !world) return { state: 'paused' } as const;
    if (reinforcement.suspended) return { state: reinforcement.suspended };
    if (this.pending.has('production')) return { state: 'pending' } as const;
    if (this.session?.opening?.decision.state === 'waiting_for_funds') return { state: 'waiting_for_opening' } as const;
    if (!this.frame.world || !this.frame.canTrain) return { state: 'no_producer' } as const;
    return this.planProduction(world, new Set([...reinforcement.manual, ...reinforcement.rejected]));
  }

  private endMatch(): void {
    this.mode = 'paused';
    this.session = undefined;
    this.pending.clear();
    this.command = null;
    this.productionCommand = null;
    this.openingCommand = null;
  }

  private publish(): void {
    const status = this.status;
    if (JSON.stringify(status) === JSON.stringify(this.published)) return;
    this.published = status;
    this.onChange(status);
  }
}
