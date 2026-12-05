import type { AgentMode, AgentStatus } from '../../agent-api';
import { observedEffect, type Intent, type PendingCommand, type Submission } from './commands';
import { assessCombat, type CombatEvaluator } from './combat-evaluator';
import { decideSquad, selectSquad, type SquadMember } from './squad';
import type { Frame } from './world';

interface MatchSession {
  matchId: string;
  lastSequence: number;
  members?: SquadMember[];
  blocked: Set<string>;
  retreatUntil: number;
  decision?: ReturnType<typeof decideSquad>;
}

export class AgentRuntime {
  private frame: Frame = { matchId: null, world: null, reason: 'disconnected' };
  private mode: AgentMode = 'paused';
  private session?: MatchSession;
  private pending?: PendingCommand;
  private command: AgentStatus['command'] = null;
  private published?: AgentStatus;

  constructor(
    private readonly send: (intent: Intent) => Promise<Submission> | undefined,
    private readonly onChange: (status: AgentStatus) => void,
    private readonly now: () => number = Date.now,
    private readonly evaluateCombat: CombatEvaluator = assessCombat,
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
      canControl: frame.world !== null && frame.canControl,
      squadSize: decision?.size ?? 0,
      phase: decision?.phase ?? 'waiting',
      reason,
      nextAction: decision?.next?.action.type ?? null,
      command: this.command,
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
    if (!frame.world || frame.matchId !== matchId || (mode === 'control' && !frame.canControl)) return this.status;
    if (this.mode !== mode) {
      if (this.mode === 'paused' || !this.session) {
        this.session = { matchId, lastSequence: 0, blocked: new Set(), retreatUntil: 0 };
        if (!this.pending) this.command = null;
      }
      this.mode = mode;
      this.advance();
      this.publish();
    }
    return this.status;
  }

  takeOver(matchId: string, unitId: string): void {
    const { session, frame } = this;
    if (!session || session.matchId !== matchId || !session.members?.some(member => member.id === unitId)) return;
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
    const members = session.members ?? selectSquad(world);
    if (members.length) session.members = members;
    session.lastSequence = world.sequence;
    const decision = decideSquad(world, members, session.retreatUntil, session.blocked, this.evaluateCombat);
    session.retreatUntil = decision.retreatUntil;
    session.decision = decision;
    if (this.mode !== 'control' || !frame.canControl || this.pending || !decision.next) return;
    const intent = decision.next;
    const before = world.soldiers.get(intent.unitId);
    if (!before) return;
    const result = this.send(intent);
    if (!result) return;

    const pending: PendingCommand = { intent, before };
    this.pending = pending;
    this.command = { action: intent.action.type, state: 'sending' };
    void result.then(
      outcome => this.receiveResult(pending, outcome),
      () => this.receiveResult(pending, { kind: 'unknown' }),
    );
  }

  private receiveResult(pending: PendingCommand, outcome: Submission): void {
    if (this.pending !== pending) return;
    pending.receipt = { result: outcome, receivedAt: this.now() };
    if (outcome.kind === 'busy') {
      this.pending = undefined;
      this.command = null;
    } else if (outcome.kind === 'rejected' || outcome.kind === 'unavailable') {
      this.finishCommand(pending, 'rejected');
      if (outcome.kind === 'unavailable') this.mode = 'observe';
    } else {
      this.command = { action: pending.intent.action.type, state: outcome.kind };
      this.reconcile();
    }
    this.publish();
  }

  private reconcile(): void {
    const pending = this.pending;
    if (!pending) return;
    const outcome = observedEffect(pending, this.frame.world, this.now());
    if (outcome) this.finishCommand(pending, outcome);
  }

  private finishCommand(pending: PendingCommand, outcome: 'observed' | 'unknown' | 'rejected'): void {
    this.pending = undefined;
    this.command = { action: pending.intent.action.type, state: outcome };
    if (outcome !== 'observed') this.session?.blocked.add(pending.intent.unitId);
  }

  private endMatch(): void {
    this.mode = 'paused';
    this.session = undefined;
    this.pending = undefined;
    this.command = null;
  }

  private publish(): void {
    const status = this.status;
    if (JSON.stringify(status) === JSON.stringify(this.published)) return;
    this.published = status;
    this.onChange(status);
  }
}
