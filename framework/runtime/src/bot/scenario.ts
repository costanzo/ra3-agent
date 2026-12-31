import type {
  Action,
  CommandResult,
  Point,
  ProductionItem,
  Snapshot,
  Structure,
  Unit,
  UnitKind,
} from '../../../sdk/src';
import {
  canAfford,
  formationSlots,
  validDestination,
  inspectSite,
  trainingCost,
  unitActionReason,
} from '../../../sdk/src';
import { validAction } from './actions';
import { BotProcess } from './process';
import type { Recording } from './protocol';
import { withCatalogVersion } from './recorder';
import { Scheduler, type Candidate } from './scheduler';
import { layout, type Disruption, type ScenarioConfig } from './scenario-config';

const origin = { x: 1388, y: 1582, z: 210 };
const terrain = {
  name: 'offline',
  step: 40,
  width: 2400,
  height: 2400,
  columns: 61,
  rows: 61,
  waterHeight: 200,
  elevations: Array(61 * 61).fill(210),
  landmarks: {
    starts: [
      { ...origin, slot: 1 },
      { x: 300, y: 300, slot: 2 },
    ],
    oreNodes: [
      { x: 1886.56, y: 1359.06, angle: 2.35619 },
      { x: 1101.67, y: 2101.53, angle: -0.7854 },
    ],
  },
};
const costs: Partial<Record<Structure, number>> = {
  power_plant: 800,
  barracks: 500,
  refinery: 2000,
  war_factory: 2000,
  airfield: 1000,
};
const tuition = { peacekeeper: 200, javelin: 300, attack_dog: 200 };
const unitTypes = { peacekeeper: 'Peacekeeper', javelin: 'JavelinSoldier', attack_dog: 'AttackDog' };

// A deterministic SDK exercise. It has no Bridge client, game clock or native command path.
interface Recovery {
  kind: Disruption;
  at: number;
  before: number;
  applied: boolean;
  recoveredAt?: number;
}

export class Scenario {
  private readonly rally = new Map<string, Point>();
  private readonly routes = new Map<string, { points: Point[]; index: number; loop: boolean }>();

  private relocate(id: string, target?: Point) {
    this.routes.delete(id);
    this.units = this.units.map(unit =>
      unit.id !== id
        ? unit
        : {
            ...unit,
            position: target ?? unit.position,
            movement: target ? { state: 'arrived', target } : undefined,
          },
    );
  }

  private scatter(id: string) {
    const unit = this.units.find(u => u.id === id);
    if (!unit) return;
    const { x, y } = unit.position;
    const start = Array.from(id).reduce((a, ch) => a + ch.charCodeAt(0), 0) % 8;
    for (let i = start; i < start + 8; i++) {
      const angle = (i * Math.PI) / 4;
      const point = { x: x + 100 * Math.cos(angle), y: y + 100 * Math.sin(angle) };
      if (validDestination({ source: 'demo', terrain: this.map.terrain }, point)) return point;
    }
  }

  readonly map;
  readonly events: Recovery[] = [];
  credits: number;
  private buildingIds = new Map<Snapshot['structures'][number], string>();
  private skipUntil = 0;
  private nextBuilding = 0;
  private readonly enemyBase?: Point;

  constructor(
    private readonly config?: ScenarioConfig,
    seed = 0,
  ) {
    this.map = config ? layout(config, seed) : { origin, terrain };
    this.credits = config?.credits ?? 3500;
    if (config?.objective === 'infantry_rush') {
      this.enemyBase = this.map.terrain.landmarks!.starts.find(s => s.slot !== config.spawn);
    }
  }

  structures: Snapshot['structures'][number][] = [];
  units: Unit[] = [];
  build?: { kind: Structure; finish: number };
  private readonly training = new Map<
    string,
    { kind: UnitKind; finish: number; duration: number; remaining: number }
  >();
  private nextId = 1;

  private queue(id: string, sequence: number): ProductionItem[] {
    const job = this.training.get(id);
    if (!job) return [];
    return Array.from({ length: job.remaining }, (_, index) => ({
      kind: job.kind,
      typeId: unitTypes[job.kind],
      name: null,
      state: index === 0 ? 'producing' : 'queued',
      progress: index === 0 ? 100 * (1 - (job.finish - sequence) / job.duration) : 0,
    }));
  }

  count(kind: Structure) {
    return this.structures.filter(b => b.kind === kind).length;
  }

  private nearBase(unit: Unit, radius: number) {
    const base = this.enemyBase;
    return !!base && Math.hypot(unit.position.x - base.x, unit.position.y - base.y) <= radius;
  }

  objectiveMet() {
    if (!this.enemyBase) return this.count('refinery') >= 2 && this.units.length >= 5;
    const arrived = (kind: UnitKind) => this.units.filter(u => u.kind === kind && this.nearBase(u, 250)).length;
    return (
      this.nextBuilding === 2 &&
      this.count('barracks') === 2 &&
      this.credits === 0 &&
      arrived('attack_dog') === 1 &&
      arrived('peacekeeper') === 20 &&
      arrived('javelin') === 16
    );
  }

  private amount(kind: Disruption) {
    switch (kind) {
      case 'power':
        return this.count('power_plant');
      case 'refinery':
        return this.count('refinery');
      case 'units':
        return this.units.length;
      case 'cash':
        return this.credits;
      default:
        return 0;
    }
  }

  private inject(kind: Disruption, at: number) {
    const before = this.amount(kind);
    const event = { kind, at, before, applied: before > 0 };
    this.events.push(event);
    switch (kind) {
      case 'cash':
        this.credits = 0;
        break;
      case 'gap':
        this.skipUntil = at + 3;
        event.applied = true;
        break;
      case 'timeout':
        break; // Applied to the first selected action from this frame onwards.
      case 'units':
        this.units.splice(0, 3);
        break;
      case 'power':
      case 'refinery': {
        const victims =
          kind === 'power'
            ? this.structures.filter(s => s.kind === 'power_plant')
            : this.structures.filter(s => s.kind === 'refinery').slice(0, 1);
        for (const building of victims) this.buildingIds.delete(building);
        this.structures = this.structures.filter(s => !victims.includes(s));
      }
    }
  }

  observe(sequence: number) {
    if (sequence < this.skipUntil) return false;
    for (const event of this.events) {
      if (event.recoveredAt || !event.applied || sequence <= event.at || event.kind === 'timeout') continue;
      const amount = this.amount(event.kind);
      if (event.kind === 'gap' || (event.kind === 'cash' ? amount > 0 : amount >= event.before)) {
        event.recoveredAt = sequence;
      }
    }
    return true;
  }

  advance(matchId: string, sequence: number): Snapshot {
    const { origin, terrain } = this.map;
    for (const [id, route] of this.routes) {
      const unit = this.units.find(u => u.id === id);
      if (!unit) {
        this.routes.delete(id);
        continue;
      }
      const position = route.points[route.index++];
      this.units = this.units.map(u => (u !== unit ? u : { ...u, position, movement: undefined }));
      if (route.index === route.points.length) {
        if (route.loop) route.index = 0;
        else this.routes.delete(id);
      }
    }
    for (const [id, job] of this.training) {
      if (sequence < job.finish) continue;
      this.units.push({
        id: 'unit-' + this.nextId++,
        kind: job.kind,
        available: true,
        position: this.rally.get(id) ?? origin,
        stance: 'guard',
      });
      if (--job.remaining === 0) this.training.delete(id);
      else job.finish += job.duration;
    }
    this.credits += this.count('refinery') * (this.config?.income ?? 125);
    const event = this.config?.events.find(e => e.at === sequence);
    if (event) this.inject(event.kind, sequence);
    const producers = this.structures
      .filter(b => b.kind === 'barracks')
      .map(b => {
        const id = this.buildingIds.get(b)!;
        const job = this.training.get(id);
        return { id, available: true, costs: tuition, queue: job ? Array<UnitKind>(job.remaining).fill(job.kind) : [] };
      });
    const base = this.enemyBase;
    return {
      source: 'demo',
      matchId,
      sequence,
      capturedAt: sequence * 250,
      mode: 'control',
      terrain,
      capabilities: { canBuild: true, canTrain: !!producers.length, canControl: true, moveTo: true },
      units: [...this.units],
      structures: [...this.structures],
      constructionComplete: true,
      roster: { self: { id: 1, unitsComplete: true, buildingsComplete: true }, allies: [], enemies: [{ id: 2 }] },
      observedUnits: this.units.map(u => ({
        id: u.id,
        controlId: u.id,
        ownership: 'local',
        contained: false,
        typeId: unitTypes[u.kind],
        position: u.position,
        playerId: 1,
      })),
      enemies: [],
      buildings: [
        {
          id: 'yard',
          ownership: 'local',
          constructionYard: true,
          typeId: '0x61A093F6',
          position: origin,
          productionQueue: this.build
            ? [
                {
                  kind: this.build.kind,
                  typeId: this.build.kind,
                  name: null,
                  progress: this.build.finish <= sequence ? 100 : null,
                  state: this.build.finish <= sequence ? 'ready_to_place' : 'producing',
                },
              ]
            : [],
        },
        ...(base && this.units.some(u => this.nearBase(u, 400))
          ? [
              {
                id: 'target',
                ownership: 'enemy' as const,
                constructionYard: true,
                typeId: '0x356FA3A9',
                position: base,
                playerId: 2,
              },
            ]
          : []),
        ...this.structures.map(b => ({
          id: this.buildingIds.get(b),
          ...(b.kind === 'barracks' && { productionQueue: this.queue(this.buildingIds.get(b)!, sequence) }),
          typeId: b.kind,
          position: b.position,
          constructionYard: false,
          ownership: 'local' as const,
        })),
      ],
      yards: [
        {
          id: 'yard',
          available: true,
          position: origin,
          costs,
          queue: this.build ? [{ kind: this.build.kind, ready: this.build.finish <= sequence }] : [],
        },
      ],
      producers,
      economy: {
        complete: true,
        credits: this.credits,
        remainingQueueCost: 0,
        power: {
          generated: (base ? 50 : 0) + 100 * this.count('power_plant'),
          consumed: 25 * (this.structures.length - this.count('power_plant')),
        },
      },
    };
  }

  blocked(snapshot: Snapshot, action: Action) {
    if (action.type === 'build' || action.type === 'place') {
      if (action.buildingId !== 'yard') return 'unknown_yard';
      if (action.type === 'build') {
        if (!Object.hasOwn(costs, action.kind)) return 'unsupported';
        if (this.build || costs[action.kind]! > this.credits) return 'busy_or_insufficient_funds';
      } else if (this.build?.kind !== action.kind || this.build.finish > snapshot.sequence) return 'not_ready';
      return inspectSite(snapshot, this.map.origin, action.kind, action.position);
    }
    if (action.type === 'rally')
      return snapshot.producers.some(p => p.id === action.buildingId) && validDestination(snapshot, action.target)
        ? undefined
        : 'rally_unavailable';
    if (action.type === 'scatter' && !this.scatter(action.unitId)) return 'invalid_point';
    if (action.type === 'group') {
      const reason = unitActionReason(snapshot, action);
      if (reason) return reason;
      if (action.order.type === 'scatter' && [action.unitId, ...action.members].some(id => !this.scatter(id)))
        return 'invalid_point';
      return;
    }
    if (action.type === 'train') {
      const price = snapshot.producers.find(p => p.id === action.buildingId)?.costs[action.kind];
      const total = trainingCost(price, action.count);
      if (
        total === undefined ||
        this.training.has(action.buildingId) ||
        !canAfford(snapshot.economy, total, action.task?.reserveCredits)
      )
        return 'training_unavailable';
      return;
    }
    if (
      !('unitId' in action) ||
      !this.units.some(u => u.id === action.unitId) ||
      action.type === 'attack' ||
      action.type === 'use_ability' ||
      action.type === 'return_to_base' ||
      action.type === 'evacuate' ||
      action.type === 'deploy_core' ||
      action.type === 'deploy'
    )
      return 'unsupported';
    if (action.type !== 'set_stance') return unitActionReason(snapshot, action);
  }

  apply(action: Action, sequence: number) {
    switch (action.type) {
      case 'build':
        this.credits -= costs[action.kind]!;
        this.build = { kind: action.kind, finish: sequence + (this.enemyBase ? 40 : 3) };
        break;
      case 'place': {
        const building = { kind: action.kind, position: action.position };
        this.structures.push(building);
        this.buildingIds.set(building, 'b' + this.nextBuilding++);
        this.build = undefined;
        break;
      }
      case 'train': {
        const kind = action.kind as UnitKind;
        const remaining = action.count;
        this.credits -= tuition[kind] * remaining;
        const duration = this.enemyBase ? (kind === 'attack_dog' ? 11 : 23) : 2;
        this.training.set(action.buildingId, { kind, finish: sequence + duration, duration, remaining });
        break;
      }
      case 'rally':
        this.rally.set(action.buildingId, action.target);
        break;
      case 'route': {
        const grouped = new Map<string, Point[]>();
        for (const step of action.steps) {
          if (step.type !== 'move') return; // This scenario has no combat model.
          const list = grouped.get(step.unitId) ?? [];
          list.push(step.target);
          grouped.set(step.unitId, list);
        }
        for (const [id, points] of grouped) {
          const loop = action.mode === 'patrol';
          const unit = this.units.find(u => u.id === id)!;
          if (loop) points.push(unit.position);
          this.relocate(id);
          this.routes.set(id, { points, index: 0, loop });
        }
        break;
      }
      case 'group':
        for (const unitId of [action.unitId, ...action.members]) this.apply({ ...action.order, unitId }, sequence);
        break;
      case 'formation': {
        const slots = formationSlots(action);
        [action.unitId, ...action.members].forEach((id, i) => this.relocate(id, slots[i]));
        break;
      }
      case 'scatter':
      case 'stop':
        this.relocate(action.unitId, action.type === 'scatter' ? this.scatter(action.unitId) : undefined);
        break;
      case 'move':
        this.routes.delete(action.unitId);
      case 'set_stance':
        this.units = this.units.map(unit => {
          if (unit.id !== action.unitId) return unit;
          if (action.type === 'set_stance') return { ...unit, movement: undefined, stance: action.stance };
          return {
            ...unit,
            position: action.target,
            movement: { state: 'arrived', target: action.target, ...(action.mode && { mode: action.mode }) },
          };
        });
    }
  }
}

interface MatchOptions {
  config?: ScenarioConfig;
  seed?: number;
  cwd?: string;
  interrupt?: boolean;
  signal?: AbortSignal;
  write?: (row: Recording) => void;
  sample?: (sequence: number, elapsedMs: number, candidates: Candidate[], rssBytes?: number) => void;
}

export async function runMatch(entry: string, matchId: string, options: MatchOptions) {
  const { config, interrupt, sample } = options;
  const write = options.write && withCatalogVersion(options.write);
  const worker = new BotProcess(entry, undefined, options.cwd);
  const game = new Scenario(config, options.seed);
  const scheduler = new Scheduler();
  const frames = config?.frames ?? 100;
  let results: CommandResult[] = [];
  let resetEvents = false;
  let timeout = interrupt;
  const delayed: { event: Recovery; result: CommandResult; due: number }[] = [];
  try {
    for (let sequence = 1; sequence <= frames; sequence++) {
      options.signal?.throwIfAborted();
      const snapshot = game.advance(matchId, sequence);
      if (!game.observe(sequence) || (interrupt && (sequence === 30 || sequence === 31))) {
        resetEvents = true;
        scheduler.resetTurns();
        continue;
      }
      while (delayed.length && delayed[0].due <= sequence) {
        const { event, result } = delayed.shift()!;
        event.recoveredAt = sequence;
        results.push(result);
      }
      const step = {
        snapshot: sequence === 1 ? snapshot : { ...snapshot, terrain: undefined },
        reuseTerrain: sequence > 1,
        results,
        resetEvents,
      };
      resetEvents = false;
      write?.(step);
      for (const result of results) scheduler.feedback(result);
      const measureMemory = !!sample && (sequence === 1 || sequence % 25 === 0 || sequence === frames);
      const { actions, elapsedMs, rssBytes } = await worker.step(step, measureMemory);
      if (!actions.every(validAction)) throw new Error('模拟中收到无效动作');
      const candidates = scheduler.choose(
        actions,
        actions.map((_, i) => [matchId, sequence, i].join('/')),
        actions.map(action => game.blocked(snapshot, action)),
        snapshot.capturedAt,
      );
      sample?.(sequence, elapsedMs, candidates, rssBytes);
      write?.({
        type: 'arbitration',
        botCatalogHash: worker.catalogHash,
        trace: {
          matchId,
          sequence,
          validatedSequence: sequence,
          validatedAt: snapshot.capturedAt,
          mode: 'control',
          elapsedMs,
          candidates,
        },
      });
      results = candidates.map(({ action, id, selected, reason }): CommandResult => {
        if (!selected) return { id, sequence, action, status: 'skipped', reason };
        game.apply(action, sequence);
        const result = { id, sequence, action, status: 'confirmed' } as const;
        const event = game.events.find(e => e.kind === 'timeout' && !e.applied);
        if (event || (timeout && sequence >= 32)) {
          if (event) {
            event.applied = true;
            delayed.push({ event, result, due: sequence + 3 });
          }
          timeout = false;
          return { ...result, status: 'unknown', reason: 'observation_timeout' };
        }
        return result;
      });
    }
    const objective = game.objectiveMet();
    const recovered = game.events.every(e => e.recoveredAt !== undefined);
    const outcome = interrupt ? 'interrupted' : objective && recovered ? 'goal_met' : 'goal_missed';
    worker.end(results, interrupt ? undefined : 'left_match');
    await worker.waitForEnd();
    if (outcome === 'interrupted') write?.({ type: 'match_interrupted', matchId, reason: 'waiting_for_game', results });
    else write?.({ type: 'match_end', matchId, reason: 'left_match', results, simulation: outcome });
    return {
      matchId,
      outcome,
      structures: game.structures.length,
      units: game.units.length,
      credits: game.credits,
      refineries: game.count('refinery'),
      events: game.events,
    };
  } catch (error) {
    worker.end();
    await worker.waitForEnd().catch(() => {});
    throw error;
  }
}

export async function simulate(entry: string, write: (row: Recording) => void, faults = false, cwd?: string) {
  const summaries = [];
  for (const matchId of ['demo-1', 'demo-2']) {
    const { outcome, structures, units, credits } = await runMatch(entry, matchId, {
      write,
      cwd,
      interrupt: faults && matchId === 'demo-1',
    });
    summaries.push({ matchId, outcome, structures, units, credits });
  }
  return summaries;
}
