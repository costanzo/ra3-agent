import type { CommandUpdate } from '../../../command-history';
import { controllableUnit, type Action, type AgentStatus, type CommandFailure, type CommandState, type Frame, type Intent,
  type OpeningStatus, type ReinforcementStatus, type Soldier, type Submission, type SubmitIntent, type WorldView } from './contracts';

export type AgentCommandObserver = (intent: Intent, update: CommandUpdate) => void;

const MINIMUM_PROGRESS = 40;
const OBSERVATION_TIMEOUT_MS = 3500;
const PLACEMENT_TOLERANCE = 75;

interface PendingCommand {
  intent: Intent;
  confirms: (world: WorldView) => boolean;
  receipt?: { result: Submission; receivedAt: number };
}

function trackCommand(intent: Intent, world: WorldView): PendingCommand | undefined {
  if ('buildingId' in intent) {
    const { buildingId, action } = intent;
    if (action.type === 'train') {
      const producer = world.production?.producers.get(buildingId);
      if (producer?.queue?.length !== 0 || !producer.options.has(action.kind)) return;
      return { intent, confirms: next => next.production?.producers.get(buildingId)?.queue?.includes(action.kind) === true };
    }
    const yard = world.construction?.yards.get(buildingId);
    if (!yard?.costs.has(action.kind)) return;
    if (action.type === 'build') {
      if (yard.queue.length !== 0) return;
      return {
        intent,
        confirms: next => next.construction?.yards.get(buildingId)?.queue.some(item => item.kind === action.kind) === true,
      };
    }
    if (!yard.queue.some(item => item.kind === action.kind && item.ready)) return;
    const { x, y } = action.position;
    const placed = (snapshot: WorldView) => snapshot.construction?.owned.some(building => (
      building.kind === action.kind && Math.hypot(building.position.x - x, building.position.y - y) <= PLACEMENT_TOLERANCE
    )) === true;
    if (placed(world)) return;
    return { intent, confirms: placed };
  }

  const before = controllableUnit(world, intent.unitId);
  if (!before || (intent.action.type === 'hold_ground' && !before.stance)) return;
  return {
    intent,
    confirms: next => {
      const unit = controllableUnit(next, intent.unitId);
      return !!unit && tookEffect(intent.action, before, unit);
    },
  };
}

function observedEffect(command: PendingCommand, world: WorldView | null, now: number) {
  const { intent, receipt } = command;
  if (!receipt) return;
  const { result } = receipt;
  if (result.kind !== 'submitted' && result.kind !== 'unknown') return;
  const minSequence = result.kind === 'submitted' ? result.sequence ?? 0 : 0;
  if (world && world.matchId === intent.matchId && world.sequence > intent.sequence && world.sequence >= minSequence
    && command.confirms(world)) return 'observed';
  if (now - receipt.receivedAt >= OBSERVATION_TIMEOUT_MS) return 'unknown';
}

function tookEffect(action: Action, before: Soldier, unit: Soldier): boolean {
  if (action.type === 'hold_ground') return unit.stance === 'hold_ground';
  const dx = unit.position.x - before.position.x;
  const dy = unit.position.y - before.position.y;
  switch (action.direction) {
    case 'up': return dy >= MINIMUM_PROGRESS;
    case 'down': return -dy >= MINIMUM_PROGRESS;
    case 'left': return -dx >= MINIMUM_PROGRESS;
    case 'right': return dx >= MINIMUM_PROGRESS;
  }
}

export class CommandExecutor {
  private readonly pending = new Map<string, PendingCommand & { owner: string }>();
  squadCommand: AgentStatus['command'] = null;
  reinforcementCommand: ReinforcementStatus['command'] = null;
  openingCommand: OpeningStatus['command'] = null;

  constructor(
    private readonly submit: SubmitIntent,
    private readonly currentWorld: () => WorldView | null,
    private readonly onFailure: (owner: string, intent: Intent, failure: CommandFailure) => void,
    private readonly onChange: () => void,
    private readonly now: () => number,
    private readonly onCommand?: AgentCommandObserver,
  ) {}

  get productionBusy(): boolean {
    return this.pending.has('production');
  }

  unitBusy(owner: string): boolean {
    return this.pending.has('unit:' + owner);
  }

  *pendingUnits(): Iterable<[string, string]> {
    for (const { intent, owner } of this.pending.values()) {
      if ('unitId' in intent) yield [intent.unitId, owner];
    }
  }

  get openingPending(): boolean {
    const action = this.pending.get('production')?.intent.action.type;
    return action === 'build' || action === 'place';
  }

  available(owner: string, intent: Intent, frame: Extract<Frame, { world: WorldView }>): boolean {
    if (intent.matchId !== frame.matchId || intent.sequence !== frame.world.sequence) return false;
    if ('buildingId' in intent) return !this.productionBusy && (intent.action.type === 'train' ? frame.canTrain : frame.canBuild);
    return frame.canControl && !this.unitBusy(owner);
  }

  dispatch(owner: string, intent: Intent, frame: Extract<Frame, { world: WorldView }>): boolean {
    if (!this.available(owner, intent, frame)) return false;
    const { world } = frame;
    const lane = 'buildingId' in intent ? 'production' : 'unit:' + owner;
    const pending = trackCommand(intent, world);
    if (!pending) return false;
    const result = this.submit(intent);
    if (!result) return false;

    const command = { ...pending, owner };
    this.pending.set(lane, command);
    this.onCommand?.(intent, { state: 'sending' });
    this.setCommand(owner, intent, 'sending');
    void result.then(
      outcome => this.receiveResult(lane, command, outcome),
      () => this.receiveResult(lane, command, { kind: 'unknown', reason: 'request_failed' }),
    );
    return true;
  }

  reconcile(): void {
    const now = this.now();
    const world = this.currentWorld();
    for (const [lane, pending] of this.pending) {
      const outcome = observedEffect(pending, world, now);
      if (outcome) this.finish(lane, pending, outcome);
    }
  }

  reset(): void {
    this.pending.clear();
    this.squadCommand = this.reinforcementCommand = this.openingCommand = null;
  }

  private receiveResult(lane: string, pending: PendingCommand & { owner: string }, outcome: Submission): void {
    if (this.pending.get(lane) !== pending) return;
    pending.receipt = { result: outcome, receivedAt: this.now() };
    if (outcome.kind === 'busy') {
      this.pending.delete(lane);
      this.onCommand?.(pending.intent, {
        state: outcome.clicksSent ? 'unknown' : 'not_sent', reason: outcome.reason, clicksSent: outcome.clicksSent,
      });
      this.setCommand(pending.owner, pending.intent, null);
    } else if (outcome.kind === 'rejected' || outcome.kind === 'unavailable') {
      this.finish(lane, pending, outcome.kind);
    } else {
      this.onCommand?.(pending.intent, outcome.kind === 'submitted' ? { state: 'submitted' }
        : { state: 'unknown', reason: outcome.reason, clicksSent: outcome.clicksSent });
      this.setCommand(pending.owner, pending.intent, outcome.kind);
      this.reconcile();
    }
    this.onChange();
  }

  private finish(lane: string, pending: PendingCommand & { owner: string }, outcome: 'observed' | CommandFailure): void {
    this.pending.delete(lane);
    const receipt = pending.receipt?.result;
    const detail = receipt?.kind !== 'submitted' ? receipt : undefined;
    this.onCommand?.(pending.intent, outcome === 'observed' ? { state: 'confirmed' } : {
      state: detail?.clicksSent ? 'unknown' : outcome === 'unavailable' || detail?.notSent ? 'not_sent' : outcome,
      reason: detail?.reason ?? (outcome === 'unknown' ? 'observation_timeout' : undefined),
      clicksSent: detail?.clicksSent,
    });
    this.setCommand(pending.owner, pending.intent, outcome === 'unavailable' ? 'rejected' : outcome);
    if (outcome !== 'observed') this.onFailure(pending.owner, pending.intent, outcome);
  }

  private setCommand(owner: string, intent: Intent, state: CommandState | null): void {
    if ('buildingId' in intent) {
      if (intent.action.type === 'train') {
        if (owner === 'reinforcement') this.reinforcementCommand = state ? { unit: intent.action.kind, state } : null;
      } else if (owner === 'construction') this.openingCommand = state ? { action: intent.action.type, state } : null;
    } else if (owner === 'squad') {
      this.squadCommand = state ? { action: intent.action.type, state } : null;
    }
  }
}

export class CommandGate {
  private inFlight?: Promise<unknown>;
  private manualWaiting = false;

  agent(run: () => Promise<Submission>): Promise<Submission> | undefined {
    if (!this.inFlight && !this.manualWaiting) return this.start(run);
  }

  async manual<T>(run: () => Promise<T>, busy: T, takeOver?: () => void): Promise<T> {
    if (this.manualWaiting) return busy;
    this.manualWaiting = true;
    try {
      takeOver?.();
      await this.inFlight;
      return await this.start(run);
    } finally {
      this.manualWaiting = false;
    }
  }

  private start<T>(run: () => Promise<T>): Promise<T> {
    const result = Promise.resolve().then(run);
    const done = result.then(() => undefined, () => undefined);
    this.inFlight = done;
    void done.then(() => {
      if (this.inFlight === done) this.inFlight = undefined;
    });
    return result;
  }
}
