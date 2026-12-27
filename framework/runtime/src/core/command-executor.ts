import type { CommandUpdate } from '../command-history';
import type { AttackOrder, Commitment } from '../../../sdk/src';
import { canAfford, clearanceCost, trainingCost } from '../../../sdk/src/economy';
import { protocolAllowed } from './protocols';
import { abilityReason, maintenanceReason } from '../../../sdk/src/capabilities';
import { deploymentObserver, sameDeployment } from './deployment';
import { checkAttack } from './attack';
import { evacuationIds, sameEvacuation } from './evacuation';
import { currentQueueTarget, queueTransitionObserved } from './production-queue';
import { arrivalRadius, validDestination } from '../../../sdk/src/unit-actions';
import { MoveTracker, stallMs, startDistance } from './move-tracker';
import { buildingPlaced } from './managers/building-manager';
import {
  controllableUnit,
  type Action,
  type AgentStatus,
  type CommandFailure,
  type CommandState,
  type Frame,
  type Intent,
  type OpeningStatus,
  type ReinforcementStatus,
  type Soldier,
  type Submission,
  type SubmitIntent,
  type TaskUnitIntent,
  type WorldView,
} from './contracts';

export type AgentCommandObserver = (intent: Intent, update: CommandUpdate) => void;

const MINIMUM_PROGRESS = 40;
const OBSERVATION_TIMEOUT_MS = 3500;
const ATTACK_REPEAT_MS = 1500;

interface PendingCommand {
  submissionOnly?: boolean;
  commitment?: Commitment;
  intent: Intent;
  confirms: (world: WorldView) => boolean;
  observedSequence?: number;
  receipt?: { result: Submission; receivedAt: number };
}

function trackCommand(intent: Intent, world: WorldView): PendingCommand | undefined {
  if ('protocolId' in intent) {
    if (!protocolAllowed(world, intent.action.type, intent.protocolId)) return;
    if (intent.action.type === 'activate_protocol') {
      const playerId = world.roster?.self.id;
      return {
        intent,
        confirms: next => {
          if (next.source !== 'demo' || next.roster?.self.id !== playerId) return false;
          const rows = next.protocols?.filter(p => p.id === intent.protocolId);
          if (rows?.length !== 1 || rows[0].state !== 'cooling_down') return false;
          const seconds = rows[0].cooldownSeconds;
          return seconds !== undefined && Number.isSafeInteger(seconds) && seconds > 0;
        },
      };
    }
    return { intent, confirms: next => next.protocols?.some(p => p.id === intent.protocolId) === true };
  }
  if ('buildingId' in intent) {
    const { buildingId, action } = intent;
    if ('itemId' in action) {
      if (!currentQueueTarget(world, buildingId, action)) return;
      // A job can disappear because it finished before the cancellation reached the game.
      if (action.type === 'cancel') return { intent, submissionOnly: true, confirms: () => false };
      const playerId = world.roster?.self.id;
      return {
        intent,
        confirms: next => next.roster?.self.id === playerId && queueTransitionObserved(next, buildingId, action),
      };
    }
    if (action.type === 'train') {
      const producer = world.production?.producers.get(buildingId);
      const cost = trainingCost(producer?.options.get(action.kind), action.count);
      if (
        producer?.queue?.length !== 0 ||
        producer.disabled?.has(action.kind) ||
        cost === undefined ||
        !world.production ||
        !canAfford(world.production, cost, 'reserveCredits' in intent ? intent.reserveCredits : 0)
      )
        return;
      return {
        intent,
        commitment: { ...action, buildingId, cost },
        confirms: next => next.production?.producers.get(buildingId)?.queue?.includes(action.kind) === true,
      };
    }
    if (action.type === 'repair' || action.type === 'sell') {
      const control = world.maintenance?.get(buildingId);
      if (world.source !== 'native' || !control || maintenanceReason(control, action)) return;
      // Selling cannot be distinguished from destruction in a later observation.
      if (action.type === 'sell') return { intent, submissionOnly: true, confirms: () => false };
      return {
        intent,
        confirms: next => {
          const current = next.maintenance?.get(buildingId);
          return current?.typeId === control.typeId && current.repairing === action.enabled;
        },
      };
    }
    const yard = world.construction?.yards.get(buildingId);
    if (action.type === 'upgrade_clearance') {
      if (world.source !== 'native' || yard?.clearance !== 'available' || yard.queue.length) return;
      return {
        intent,
        commitment: { ...action, buildingId, cost: clearanceCost },
        confirms: next => {
          const state = next.construction?.yards.get(buildingId)?.clearance;
          return state === 'researching' || state === 'unlocked';
        },
      };
    }
    if (!yard?.costs.has(action.kind)) return;
    if (action.type === 'build') {
      if (yard.queue.length !== 0) return;
      return {
        intent,
        commitment: { ...action, buildingId, cost: yard.costs.get(action.kind)! },
        confirms: next =>
          next.construction?.yards.get(buildingId)?.queue.some(item => item.kind === action.kind) === true,
      };
    }
    if (!yard.queue.some(item => item.kind === action.kind && item.ready)) return;
    const placed = (snapshot: WorldView) =>
      snapshot.construction?.complete === true && buildingPlaced(snapshot, action.kind, action.position);
    if (placed(world)) return;
    return { intent, confirms: placed };
  }

  const before = controllableUnit(world, intent.unitId);
  const { action } = intent;
  if (action.type === 'evacuate') {
    const group = sameEvacuation(world, intent.unitId, action);
    if (!group) return;
    const playerId = world.roster?.self.id;
    return {
      intent,
      confirms: next =>
        next.source === 'native' &&
        group.passengers.every(p =>
          next.observedUnits?.some(
            unit =>
              unit.ownership === 'local' &&
              unit.playerId === playerId &&
              unit.id === p.id &&
              unit.typeId === p.typeId &&
              unit.contained === false &&
              (unit.health?.current ?? 0) > 0,
          ),
        ),
    };
  }
  if (action.type === 'deploy' || action.type === 'deploy_core') {
    if (!sameDeployment(world, intent.unitId, action)) return;
    return { intent, confirms: deploymentObserver(world, intent.unitId, action) };
  }
  // Neither the attacker nor the return command has attributable execution telemetry.
  if (
    action.type === 'use_ability' ||
    action.type === 'return_to_base' ||
    (action.type === 'attack' && world.source === 'native')
  )
    return { intent, submissionOnly: true, confirms: () => false };
  if (!before) return;
  if (action.type === 'set_mode') {
    if (
      world.source !== 'native' ||
      typeof before.alternateMode !== 'boolean' ||
      before.alternateMode === action.alternate
    )
      return;
    return {
      intent,
      confirms: next => {
        const unit = controllableUnit(next, intent.unitId);
        return !!unit && unit.kind === before.kind && unit.alternateMode === action.alternate;
      },
    };
  }
  if (action.type === 'attack') {
    // Native acknowledgement only proves the order reached the game. A target's
    // health can change because of an entirely different attacker.
    const target = (sample: WorldView) =>
      sample.visibleEnemies.find(enemy => enemy.id === action.targetId && enemy.playerId === action.playerId);
    const health = target(world)?.health?.current;
    if (health === undefined || health <= 0) return;
    return {
      intent,
      confirms: next => {
        const current = target(next)?.health?.current;
        return current !== undefined && current < health;
      },
    };
  }
  if ((action.type === 'hold_ground' || action.type === 'set_stance') && !before.stance) return;
  return {
    intent,
    confirms: next => {
      const unit = controllableUnit(next, intent.unitId);
      return !!unit && tookEffect(action, before, unit);
    },
  };
}

function observedEffect(command: PendingCommand, world: WorldView | null, now: number) {
  const { intent, receipt } = command;
  // Polling can see a short-lived effect before the HTTP response arrives.
  // Retain its sequence, not the whole frame, until we know the receipt's lower bound.
  if (world && world.matchId === intent.matchId && world.sequence > intent.sequence && command.confirms(world)) {
    command.observedSequence = Math.max(command.observedSequence ?? 0, world.sequence);
  }
  if (!receipt) return;
  const { result } = receipt;
  if (result.kind !== 'submitted' && result.kind !== 'unknown') return;
  const minSequence = result.kind === 'submitted' ? (result.sequence ?? 0) : 0;
  // A manual action can cause the same queue change or cooldown.
  const needsReceipt = intent.action.type === 'activate_protocol' || 'itemId' in intent.action;
  const attributable = !needsReceipt || (result.kind === 'submitted' && minSequence > intent.sequence);
  if (attributable && command.observedSequence !== undefined && command.observedSequence >= minSequence)
    return 'observed';
  const timeout =
    intent.action.type === 'deploy' || intent.action.type === 'deploy_core'
      ? 12000
      : intent.action.type === 'move' && intent.action.target
        ? stallMs
        : OBSERVATION_TIMEOUT_MS;
  if (now - receipt.receivedAt >= timeout) return 'unknown';
}

function tookEffect(
  action: Action | Extract<TaskUnitIntent['action'], { type: 'set_stance' }>,
  before: Pick<Soldier, 'position'>,
  unit: Pick<Soldier, 'position' | 'stance'>,
): boolean {
  if (action.type === 'hold_ground') return unit.stance === 'hold_ground';
  if (action.type === 'set_stance') return unit.stance === action.stance;
  const dx = unit.position.x - before.position.x;
  const dy = unit.position.y - before.position.y;
  if (action.target) {
    return (
      Math.hypot(dx, dy) >= startDistance ||
      Math.hypot(unit.position.x - action.target.x, unit.position.y - action.target.y) <= arrivalRadius
    );
  }
  switch (action.direction) {
    case 'up':
      return dy >= MINIMUM_PROGRESS;
    case 'down':
      return -dy >= MINIMUM_PROGRESS;
    case 'left':
      return -dx >= MINIMUM_PROGRESS;
    case 'right':
      return dx >= MINIMUM_PROGRESS;
  }
}

export class CommandExecutor {
  readonly moves = new MoveTracker();
  private readonly pending = new Map<string, PendingCommand & { owner: string }>();
  private readonly lastAttacks = new Map<string, { action: AttackOrder; until: number }>();
  private submittedSequence?: number;
  private readonly uncertainExternalTargets = new Set<string>();
  squadCommand: AgentStatus['command'] = null;
  reinforcementCommand: ReinforcementStatus['command'] = null;
  openingCommand: OpeningStatus['command'] = null;

  constructor(
    private readonly submit: SubmitIntent,
    private readonly currentWorld: () => WorldView | null,
    private readonly onFailure: (owner: string, intent: Intent, failure: CommandFailure) => void,
    private readonly onChange: () => void,
    private readonly now: () => number,
    private readonly onCommand?: (intent: Intent, update: CommandUpdate, owner: string) => void,
  ) {}

  get productionBusy(): boolean {
    return this.pending.has('production');
  }

  pendingProduction(world: WorldView): Commitment | undefined {
    const order = this.pending.get('production');
    if (order?.intent.matchId !== world.matchId || order.confirms(world)) return;
    if (!order.receipt && order.observedSequence !== undefined) return;
    return order.commitment;
  }

  /** Survives worker replacement. Only reset() releases an unresolved timeout. */
  externalReservations(): ReadonlySet<string> {
    const targets = new Set(this.uncertainExternalTargets);
    for (const command of this.pending.values()) targets.add(this.target(command.intent));
    for (const [id] of this.pendingUnits()) targets.add('unit:' + id);
    return targets;
  }

  unitBusy(owner: string): boolean {
    return this.pending.has('unit:' + owner);
  }

  *pendingUnits(): Iterable<[string, string]> {
    for (const { intent, owner } of this.pending.values()) {
      if (intent.action.type === 'evacuate') {
        for (const id of evacuationIds(intent.action)) yield [id, owner];
      } else if ('unitId' in intent) yield [intent.unitId, owner];
    }
  }

  get openingPending(): boolean {
    const action = this.pending.get('production')?.intent.action.type;
    return action === 'build' || action === 'place';
  }

  available(owner: string, intent: Intent, frame: Extract<Frame, { world: WorldView }>): boolean {
    if (intent.matchId !== frame.matchId || intent.sequence !== frame.world.sequence) return false;
    if (intent.sequence === this.submittedSequence) return false;
    if (owner === 'external-bot' && this.uncertainExternalTargets.has(this.target(intent))) return false;
    if ('buildingId' in intent && intent.action.type === 'upgrade_clearance') {
      const { construction, production, source } = frame.world;
      const yard = construction?.yards.get(intent.buildingId);
      return (
        !this.productionBusy &&
        !this.uncertainExternalTargets.has('clearance') &&
        frame.canBuild &&
        source === 'native' &&
        construction?.complete === true &&
        yard?.clearance === 'available' &&
        !yard.queue.length &&
        !!production &&
        canAfford(production, clearanceCost)
      );
    }
    if ('buildingId' in intent && 'itemId' in intent.action)
      return (
        !this.productionBusy && frame.canTrain && !!currentQueueTarget(frame.world, intent.buildingId, intent.action)
      );
    if ('buildingId' in intent && (intent.action.type === 'sell' || intent.action.type === 'repair'))
      return (
        !this.productionBusy &&
        frame.world.source === 'native' &&
        !maintenanceReason(frame.world.maintenance?.get(intent.buildingId), intent.action)
      );
    if ('protocolId' in intent)
      return !this.pending.has('protocol') && protocolAllowed(frame.world, intent.action.type, intent.protocolId);
    if ('buildingId' in intent)
      return !this.productionBusy && (intent.action.type === 'train' ? frame.canTrain : frame.canBuild);
    if (this.unitBusy(owner)) return false;
    if (intent.action.type === 'evacuate') {
      const blocked = this.externalReservations();
      return (
        !!sameEvacuation(frame.world, intent.unitId, intent.action) &&
        evacuationIds(intent.action).every(id => !blocked.has('unit:' + id))
      );
    }
    if (intent.action.type === 'move' && intent.action.target) {
      return (
        frame.canControl &&
        validDestination(frame.world, intent.action.target) &&
        this.moves.canStart(intent.unitId, intent.action.target, frame.world)
      );
    }
    if (intent.action.type === 'use_ability')
      return (
        frame.canControl &&
        frame.world.source === 'native' &&
        !abilityReason(
          frame.world.actors?.get(intent.unitId),
          intent.action,
          frame.world.visibleEnemies,
          frame.world.roster,
          frame.world.observedUnits,
        )
      );
    if (intent.action.type === 'deploy' || intent.action.type === 'deploy_core')
      return frame.canControl && sameDeployment(frame.world, intent.unitId, intent.action);
    if (intent.action.type === 'return_to_base')
      return (
        frame.canControl &&
        frame.world.source === 'native' &&
        frame.world.aircraft?.get(intent.unitId)?.canReturn === true
      );
    if (intent.action.type !== 'attack') return frame.canControl;
    if (checkAttack(frame, intent.unitId, intent.action)) return false;
    const previous = this.lastAttacks.get(intent.unitId);
    const { targetType = 'unit', targetId, playerId } = intent.action;
    return (
      !previous ||
      previous.until <= this.now() ||
      previous.action.playerId !== playerId ||
      previous.action.targetId !== targetId ||
      (previous.action.targetType ?? 'unit') !== targetType
    );
  }

  private target(intent: Intent): string {
    if (intent.action.type === 'evacuate') return 'evacuation:' + intent.action.containerId;
    return 'protocolId' in intent ? 'protocol' : 'buildingId' in intent ? 'production' : 'unit:' + intent.unitId;
  }

  dispatch(owner: string, intent: Intent, frame: Extract<Frame, { world: WorldView }>): boolean {
    if (!this.available(owner, intent, frame)) return false;
    const { world } = frame;
    const lane = 'unitId' in intent ? 'unit:' + owner : this.target(intent);
    const pending = trackCommand(intent, world);
    if (!pending) return false;
    const result = this.submit(intent);
    if (!result) return false;

    const command = { ...pending, owner };
    this.moves.start(intent, world);
    this.submittedSequence = intent.sequence;
    this.pending.set(lane, command);
    this.onCommand?.(intent, { state: 'sending' }, owner);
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
    if (world) this.moves.observe(world);
    for (const [lane, pending] of this.pending) {
      const outcome = observedEffect(pending, world, now);
      if (outcome) this.finish(lane, pending, outcome);
    }
  }

  reset(): void {
    this.moves.clear();
    this.lastAttacks.clear();
    this.pending.clear();
    this.uncertainExternalTargets.clear();
    this.submittedSequence = undefined;
    this.squadCommand = this.reinforcementCommand = this.openingCommand = null;
  }

  private receiveResult(lane: string, pending: PendingCommand & { owner: string }, outcome: Submission): void {
    if (this.pending.get(lane) !== pending) return;
    pending.receipt = { result: outcome, receivedAt: this.now() };
    const { intent } = pending;
    if (
      'buildingId' in intent &&
      pending.submissionOnly &&
      (outcome.kind === 'submitted' || outcome.kind === 'unknown')
    ) {
      this.pending.delete(lane);
      this.onCommand?.(
        intent,
        outcome.kind === 'submitted' ? { state: 'submitted' } : { state: 'unknown', reason: outcome.reason },
        pending.owner,
      );
      this.onChange();
      return;
    }
    if ('unitId' in intent && pending.submissionOnly && (outcome.kind === 'submitted' || outcome.kind === 'unknown')) {
      // Do not hold the shared lane while waiting for damage or let a lost
      // receipt permanently prevent a later dodge. Only throttle this exact order.
      this.pending.delete(lane);
      if (intent.action.type === 'attack') {
        this.lastAttacks.set(intent.unitId, {
          action: intent.action,
          until: pending.receipt.receivedAt + ATTACK_REPEAT_MS,
        });
      } else this.lastAttacks.delete(intent.unitId);
      if (outcome.kind === 'submitted') {
        this.moves.interrupt(intent.unitId);
        // The player stream only acknowledges submission. There is no
        // per-attacker firing observation to confirm execution.
        this.onCommand?.(intent, { state: 'submitted' }, pending.owner);
      } else {
        this.onCommand?.(intent, { state: 'unknown', reason: outcome.reason }, pending.owner);
      }
      this.onChange();
      return;
    }
    if ('unitId' in intent && outcome.kind === 'submitted') this.lastAttacks.delete(intent.unitId);
    if (outcome.kind === 'busy') {
      this.moves.finish(pending.intent, 'not_sent');
      this.pending.delete(lane);
      this.onCommand?.(pending.intent, { state: 'not_sent', reason: outcome.reason }, pending.owner);
      this.setCommand(pending.owner, pending.intent, null);
    } else if (outcome.kind === 'rejected' || outcome.kind === 'unavailable') {
      this.finish(lane, pending, outcome.kind);
    } else {
      this.onCommand?.(
        pending.intent,
        outcome.kind === 'submitted' ? { state: 'submitted' } : { state: 'unknown', reason: outcome.reason },
        pending.owner,
      );
      this.setCommand(pending.owner, pending.intent, outcome.kind);
      this.reconcile();
    }
    this.onChange();
  }

  private finish(
    lane: string,
    pending: PendingCommand & { owner: string },
    outcome: 'observed' | CommandFailure,
  ): void {
    this.pending.delete(lane);
    const receipt = pending.receipt?.result;
    const detail = receipt?.kind !== 'submitted' ? receipt : undefined;
    const stalledMove =
      pending.intent.action.type === 'move' &&
      pending.intent.action.target &&
      receipt?.kind === 'submitted' &&
      outcome === 'unknown';
    const movement = this.moves.finish(
      pending.intent,
      outcome === 'observed' ? 'confirmed' : stalledMove ? 'stuck' : 'failed',
    );
    if (pending.owner === 'external-bot' && !stalledMove && outcome === 'unknown') {
      // An unobserved research request must never stop all subsequent reinforcement.
      this.uncertainExternalTargets.add(
        pending.intent.action.type === 'upgrade_clearance' ? 'clearance' : this.target(pending.intent),
      );
    }
    this.onCommand?.(
      pending.intent,
      outcome === 'observed'
        ? { state: 'confirmed' }
        : {
            state: outcome === 'unavailable' || detail?.notSent ? 'not_sent' : outcome,
            reason:
              outcome === 'unknown' && (pending.owner === 'external-bot' || !detail?.reason)
                ? 'observation_timeout'
                : detail?.reason,
          },
      pending.owner,
    );
    this.setCommand(pending.owner, pending.intent, outcome === 'unavailable' ? 'rejected' : outcome);
    if (outcome !== 'observed' && movement !== 'stuck') this.onFailure(pending.owner, pending.intent, outcome);
  }

  private setCommand(owner: string, intent: Intent, state: CommandState | null): void {
    if ('buildingId' in intent) {
      if (intent.action.type === 'train') {
        if (owner === 'reinforcement' && (intent.action.kind === 'peacekeeper' || intent.action.kind === 'javelin')) {
          this.reinforcementCommand = state ? { unit: intent.action.kind, state } : null;
        }
      } else if (owner === 'construction' && (intent.action.type === 'build' || intent.action.type === 'place'))
        this.openingCommand = state ? { action: intent.action.type, state } : null;
    } else if (owner === 'squad' && (intent.action.type === 'move' || intent.action.type === 'hold_ground')) {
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

  async manual<T>(run: () => Promise<T>, busy: T): Promise<T> {
    if (this.manualWaiting) return busy;
    this.manualWaiting = true;
    try {
      await this.inFlight;
      return await this.start(run);
    } finally {
      this.manualWaiting = false;
    }
  }

  private start<T>(run: () => Promise<T>): Promise<T> {
    const result = Promise.resolve().then(run);
    const done = result.then(
      () => undefined,
      () => undefined,
    );
    this.inFlight = done;
    void done.then(() => {
      if (this.inFlight === done) this.inFlight = undefined;
    });
    return result;
  }
}
