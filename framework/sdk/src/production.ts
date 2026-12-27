import type { Action, Behavior, CommandResult, Snapshot, Structure, TrainableKind } from './index';
import { propose } from './action-manager';
import { BuildOrder, PlacementRecovery } from './build-order';
import { budget, canAfford } from './economy';
import { queryType } from './catalog';

export interface ProductionGoal {
  readonly kind: TrainableKind;
  readonly count: number;
  readonly priority?: number;
}

type ProductionView = Pick<Snapshot, 'economy' | 'producers' | 'observedUnits' | 'units' | 'aircraft' | 'vehicles'>;

export function productionCount(snapshot: ProductionView, kind: TrainableKind) {
  const { economy, producers, observedUnits, units, aircraft, vehicles } = snapshot;
  const infantry = kind === 'peacekeeper' || kind === 'javelin';
  const handles =
    kind === 'vindicator' ? aircraft : kind === 'guardian' || kind === 'ifv' || kind === 'riptide' ? vehicles : units;
  const owned = infantry
    ? economy.owned[kind]
    : observedUnits.some(u => u.ownership === 'local')
      ? observedUnits.filter(
          u => u.ownership === 'local' && queryType(u.typeId) === kind && (u.health?.current ?? 1) > 0,
        ).length
      : (handles ?? []).filter(u => u.kind === kind && (u.health?.current ?? 1) > 0).length;
  const queued = infantry
    ? economy.queued[kind]
    : producers.reduce((sum, p) => sum + (p.queue?.filter(item => item === kind).length ?? 0), 0);
  const submitted = economy.inFlight?.type === 'train' && economy.inFlight.kind === kind ? 1 : 0;
  const complete = economy.complete && producers.every(p => p.queue !== null);
  return { owned, queued, submitted, complete, total: owned + queued + submitted };
}

/** A queue depth of one keeps cancellation, takeover and confirmation observable per producer. */
export class ProductionPlan implements Behavior {
  private readonly goals: readonly ProductionGoal[];
  private readonly previous = new Map<TrainableKind, ReturnType<typeof productionCount>>();
  private readonly rejected = new Map<TrainableKind, Set<string>>();
  private proposal?: { kind: TrainableKind; buildingId: string; sequence: number; pending?: string };
  private match?: string;
  private sequence = -1;
  private paused = false;
  private state = 'idle';
  get status() {
    return this.state;
  }

  constructor(
    goals: readonly ProductionGoal[],
    private readonly reserveCredits = 0,
  ) {
    const seen = new Set<string>();
    for (const g of goals) {
      const priority = g.priority ?? 50;
      if (
        !Number.isSafeInteger(g.count) ||
        g.count < 0 ||
        seen.has(g.kind) ||
        !Number.isInteger(priority) ||
        priority < 0 ||
        priority > 100
      )
        throw new Error('无效的生产目标 ' + g.kind);
      seen.add(g.kind);
    }
    if (!Number.isSafeInteger(reserveCredits) || reserveCredits < 0) throw new Error('无效的生产预留');
    this.goals = [...goals].sort((a, b) => (b.priority ?? 50) - (a.priority ?? 50));
  }

  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
  }

  onCommandResult({ action, id, sequence, status, retryable }: CommandResult) {
    const proposal = this.proposal;
    if (
      !proposal ||
      action.type !== 'train' ||
      action.kind !== proposal.kind ||
      action.buildingId !== proposal.buildingId ||
      (sequence !== undefined && sequence !== proposal.sequence) ||
      (proposal.pending && proposal.pending !== id)
    )
      return;
    if (status === 'submitted' || status === 'unknown') {
      proposal.pending = id;
      return;
    }
    this.proposal = undefined;
    if (status === 'rejected' || (status === 'skipped' && retryable === false)) {
      const stopped = this.rejected.get(action.kind) ?? new Set<string>();
      stopped.add(action.buildingId);
      this.rejected.set(action.kind, stopped);
    }
  }

  onStep(input: Snapshot, reserve = this.reserveCredits): Action | undefined {
    if (this.match !== input.matchId) {
      this.match = input.matchId;
      this.previous.clear();
      this.rejected.clear();
      this.proposal = undefined;
      this.sequence = -1;
    }
    if (input.sequence <= this.sequence) return;
    this.sequence = input.sequence;
    if (this.paused) {
      this.state = 'paused';
      return;
    }
    if (!input.economy.complete || input.producers.some(p => p.queue === null)) {
      this.state = 'data_unavailable';
      return;
    }
    // The production queue can clear one sample before the new unit is visible.
    const settling = new Set<TrainableKind>();
    for (const { kind } of this.goals) {
      const before = this.previous.get(kind);
      const current = productionCount(input, kind);
      if (before && before.queued > current.queued && before.total > current.total) settling.add(kind);
      this.previous.set(kind, current);
    }
    if (input.economy.inFlight || this.proposal?.pending) {
      this.state = 'pending';
      return;
    }
    this.state = 'target_met';
    for (const { kind, count, priority } of this.goals) {
      if (this.previous.get(kind)!.total >= count) continue;
      if (settling.has(kind)) {
        this.state = 'waiting_for_queue';
        return;
      }
      const enabled = input.producers.filter(p => p.costs[kind] !== undefined);
      const idle = enabled.filter(p => p.available && !p.queue?.length);
      const producer = idle
        .filter(p => !this.rejected.get(kind)?.has(p.id))
        .sort((a, b) => a.costs[kind]! - b.costs[kind]!)[0];
      if (!producer || !input.capabilities.canTrain) {
        if (this.state === 'target_met')
          this.state = !enabled.length ? 'no_producer' : idle.length && !producer ? 'rejected' : 'waiting_for_queue';
        continue;
      }
      if (!canAfford(input.economy, producer.costs[kind]!, reserve)) {
        this.state = input.economy.credits === null ? 'data_unavailable' : 'waiting_for_funds';
        return;
      }
      this.state = 'training';
      this.proposal = { kind, buildingId: producer.id, sequence: input.sequence };
      return propose(
        input,
        'train-' + kind,
        { type: 'train', kind, buildingId: producer.id },
        { priority, reserveCredits: reserve },
      );
    }
  }
}

export interface AlliedPolicy {
  readonly units: readonly ProductionGoal[];
  readonly reserveCredits: number;
  readonly minimumPower: number;
  readonly maxPowerPlants: number;
  readonly refineries: number;
  readonly manualRefineryPlacement?: boolean;
  readonly warFactory?: boolean;
}

/** Ongoing production after the basic Allied opening. Only one construction plan owns the yard. */
export class AlliedEconomy implements Behavior {
  readonly production: ProductionPlan;
  private readonly recovery = new PlacementRecovery();
  private match?: string;
  private plan?: { order: BuildOrder; kind: Structure };
  private sequence = -1;
  private state = 'idle';
  get status() {
    return this.state;
  }

  constructor(private readonly policy: AlliedPolicy) {
    this.production = new ProductionPlan(policy.units, policy.reserveCredits);
    if (
      ![policy.refineries, policy.maxPowerPlants, policy.minimumPower].every(n => Number.isSafeInteger(n) && n >= 0) ||
      policy.refineries > 128 ||
      policy.maxPowerPlants > 128
    )
      throw new Error('无效的扩张目标');
  }

  onCommandResult(result: CommandResult) {
    if (result.action.type === 'train') this.production.onCommandResult(result);
    if (result.action.type === 'build' || result.action.type === 'place') this.plan?.order.onCommandResult(result);
  }

  onStep(input: Snapshot): Action | undefined {
    if (this.match !== input.matchId) {
      this.match = input.matchId;
      this.plan = undefined;
      this.sequence = -1;
    }
    if (input.sequence <= this.sequence) return;
    this.sequence = input.sequence;
    const { minimumPower, maxPowerPlants, refineries, warFactory, reserveCredits } = this.policy;
    const { powerMargin } = budget(input.economy);
    if (!input.constructionComplete || powerMargin === undefined) {
      this.state = 'data_unavailable';
      return;
    }
    const count = (kind: Structure) => input.structures.filter(b => b.kind === kind).length;
    const needsPower = powerMargin < minimumPower && count('power_plant') < maxPowerPlants;
    const queue = input.yards.flatMap(y => y.queue);
    if (input.economy.inFlight) {
      this.state = 'pending';
      return;
    }
    if (
      (needsPower || powerMargin < 0) &&
      this.plan &&
      this.plan.kind !== 'power_plant' &&
      !queue.length &&
      !this.plan.order.committed
    )
      this.plan = undefined;
    // A second loss can hide a successful placement in the total count. Let the
    // order match the actual site and wait for its own queue to clear.
    let action = this.plan?.order.onStep(input);
    if (this.plan?.order.status.state === 'complete') this.plan = undefined;
    if (!this.plan) {
      // On the placement frame the old queue may still contain the just-completed structure.
      // Adopt an existing expansion only once it actually becomes ready to place.
      const ready = queue.find(
        item =>
          item.ready &&
          ((item.kind === 'refinery' && count('refinery') < refineries) ||
            (item.kind === 'power_plant' && count('power_plant') < maxPowerPlants) ||
            (item.kind === 'war_factory' && warFactory && !count('war_factory'))),
      );
      let kind = ready?.kind;
      if (!queue.length) {
        if (needsPower) kind = 'power_plant';
        else if (powerMargin >= 0 && count('refinery') < refineries) kind = 'refinery';
        else if (powerMargin >= 0 && warFactory && !count('war_factory')) kind = 'war_factory';
      }
      if (kind) {
        this.plan = {
          kind,
          order: new BuildOrder([
            {
              id: kind,
              kind,
              count: count(kind) + 1,
              placementRecovery: kind === 'power_plant' || kind === 'war_factory' ? this.recovery : undefined,
              manualPlacement: kind === 'refinery' && this.policy.manualRefineryPlacement,
            },
          ]),
        };
        action = this.plan.order.onStep(input);
      }
    }
    let reserve = reserveCredits;
    if (this.plan) {
      const { order, kind } = this.plan;
      this.state = kind + ':' + order.status.state;
      if (action && (action.type === 'build' || action.type === 'place')) {
        if (action.type === 'build' && powerMargin < 0 && kind !== 'power_plant') {
          this.state = 'low_power';
          return;
        }
        const floor = kind === 'power_plant' ? 0 : reserveCredits;
        const cost = input.yards.find(y => y.id === action.buildingId)?.costs[kind];
        if (action.type === 'place' || (cost !== undefined && canAfford(input.economy, cost, floor))) {
          return propose(input, 'expand-' + kind, action, {
            priority: kind === 'power_plant' ? 100 : 85,
            reserveCredits: floor,
          });
        }
        this.state = kind + ':waiting_for_reserve';
        return;
      }
      if (order.status.state === 'waiting_for_funds' || order.status.state === 'waiting_for_placement') return;
      // A lost yard cannot restore the desired margin. Keep the plan for its
      // return, but let surviving producers train when actual power suffices.
      const lostYard = order.status.state === 'waiting_for_yard' && input.yards.length === 0;
      if (
        order.status.state === 'unknown' ||
        (kind === 'power_plant' && !lostYard && order.status.reason !== 'placement_observed')
      )
        return;
      if (order.status.state === 'waiting_for_yard' && !queue.length) {
        reserve += input.yards.find(y => y.costs[kind] !== undefined)?.costs[kind] ?? 0;
      }
    }
    if (powerMargin < 0) {
      this.state = 'low_power';
      return;
    }
    const training = this.production.onStep(input, reserve);
    if (training) this.state = this.production.status;
    else if (!this.plan) this.state = queue.length ? 'waiting_for_queue' : this.production.status;
    return training;
  }
}
