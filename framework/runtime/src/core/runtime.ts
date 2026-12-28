import type { BotFactory, BotManager } from '../bot/manager';
import { CommandExecutor, type AgentCommandObserver } from './command-executor';
import type { AgentMode, AgentStatus, Frame, SessionBoundary, SubmitIntent } from './contracts';

interface MatchSession {
  matchId: string;
  lastSequence: number;
  processed?: number;
  bot?: BotManager;
  manualUnits: Set<string>;
  manualBuildings: Set<string>;
}

export class AgentRuntime {
  private frame: Frame = { matchId: null, world: null, reason: 'disconnected' };
  private mode: AgentMode = 'paused';
  private session?: MatchSession;
  private botName?: string;
  private readonly commands: CommandExecutor;
  private published?: AgentStatus;

  constructor(
    private createBot: BotFactory | undefined,
    submit: SubmitIntent,
    private readonly onChange: (status: AgentStatus) => void,
    now: () => number = Date.now,
    onCommand?: AgentCommandObserver,
  ) {
    this.commands = new CommandExecutor(
      submit,
      () => this.frame.world,
      now,
      (intent, update) => {
        this.session?.bot?.onCommand(intent, update);
        onCommand?.(intent, update);
        // The decision publishes once dispatch has attached the receipt handler.
        if (update.state !== 'sending') this.publish();
      },
    );
  }

  get squadMembership() {
    const session = this.session;
    return session ? { matchId: session.matchId, squads: session.bot?.squadMemberships() ?? [] } : null;
  }

  get status(): AgentStatus {
    const { frame, mode } = this;
    const bot = this.session?.bot;
    return {
      mode,
      matchId: frame.matchId,
      bot: bot
        ? { ...bot.status }
        : this.botName
          ? { name: this.botName, actions: [], skipped: [], logs: [] }
          : undefined,
      canObserve: !!frame.world && !bot?.status.error,
      canControl: !!frame.world && !!bot?.canControl(frame),
      reason: !frame.world ? frame.reason : mode === 'paused' ? 'ready' : 'running',
    };
  }

  /** Manual takeovers and pending commands belong to the match, not the worker. */
  selectBot(createBot: BotFactory | undefined, frame: Frame, name?: string): AgentStatus {
    this.mode = 'paused';
    if (this.session) {
      this.session.bot?.onEnd();
      this.session.bot = undefined;
      this.session.processed = undefined;
      this.commands.moves.clear();
    }
    this.createBot = createBot;
    this.botName = createBot ? name : undefined;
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
    if (this.session && frame.matchId !== this.session.matchId && (frame.world || frame.reason !== 'disconnected')) {
      const boundary: SessionBoundary | undefined = closing
        ? undefined
        : !frame.world && frame.interruption
          ? { type: 'match_interrupted', reason: frame.interruption }
          : { type: 'match_end', reason: frame.matchId ? 'match_changed' : 'left_match' };
      this.session.bot?.onEnd(boundary);
      this.session = undefined;
      this.mode = 'paused';
      this.commands.reset();
    }

    if (frame.world) {
      const { sequence } = frame.world;
      const session = (this.session ??= {
        matchId: frame.matchId,
        lastSequence: sequence,
        manualUnits: new Set<string>(),
        manualBuildings: new Set<string>(),
      });
      if (sequence < session.lastSequence) return;
      session.lastSequence = sequence;
      if (!session.bot && this.createBot) {
        session.bot = this.createBot();
        this.mode = 'observe';
      }
      if (autoControl && this.mode === 'observe' && session.bot?.canControl(frame)) {
        // A grant can arrive while a preview of this same sample is pending.
        if (session.processed !== undefined) this.invalidate('运行模式已切换');
        session.processed = undefined;
        this.mode = 'control';
      }
    } else {
      this.invalidate();
    }
    this.frame = frame;
    this.commands.reconcile();
    this.advance();
    this.publish();
  }

  setMode(mode: AgentMode, matchId: string | null): AgentStatus {
    const { frame, session } = this;
    if (mode === this.mode) return this.status;
    if (
      mode !== 'paused' &&
      (!session?.bot ||
        session.bot.status.error ||
        !frame.world ||
        frame.matchId !== matchId ||
        (mode === 'control' && !session.bot.canControl(frame)))
    )
      return this.status;
    this.invalidate(mode === 'paused' ? '已暂停' : '运行模式已切换');
    if (session && this.mode === 'paused') session.processed = undefined;
    this.mode = mode;
    this.advance();
    this.publish();
    return this.status;
  }

  takeOverProduction(matchId: string, buildingId: string): void {
    if (this.session?.matchId !== matchId) return;
    this.session.manualBuildings.add(buildingId);
    this.session.bot?.onBuildingTakeOver();
    this.publish();
  }

  takeOver(matchId: string, unitId: string): void {
    if (this.session?.matchId !== matchId) return;
    this.session.manualUnits.add(unitId);
    this.commands.moves.interrupt(unitId);
    this.session.bot?.onTakeOver(unitId);
    this.publish();
  }

  returnControl(matchId: string, unitId: string): void {
    if (this.session?.matchId === matchId) this.session.manualUnits.delete(unitId);
  }

  private invalidate(reason?: string): void {
    this.commands.moves.clear();
    this.session?.bot?.onInvalidate(reason);
  }

  private advance(): void {
    const { frame, mode, session, commands } = this;
    if (!frame.world || !session?.bot || mode === 'paused') return;
    const { bot, manualUnits, manualBuildings } = session;
    const { sequence } = frame.world;
    if (session.processed === sequence) return;
    session.processed = sequence;
    bot.onFrame({
      frame: { ...frame, world: { ...frame.world, movements: commands.moves.snapshot() } },
      mode,
      manualUnits,
      manualBuildings,
      inFlight: commands.pendingProduction(frame.world),
      blockedTargets: commands.reservations(),
      canSubmit: intent => commands.available(intent, frame),
      complete: intent => {
        const current = this.frame;
        if (this.session?.bot !== bot || this.mode !== mode || !current.world || current.world.sequence !== sequence)
          return;
        if (intent && mode === 'control' && !commands.dispatch(intent, current)) bot.onSkipped(intent);
        this.publish();
      },
    });
  }

  private publish(): void {
    if (this.session?.bot?.status.error) this.mode = 'paused';
    const status = this.status;
    if (JSON.stringify(status) === JSON.stringify(this.published)) return;
    this.published = status;
    this.onChange(status);
  }
}
