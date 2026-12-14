import type { Action, CommandResult, Snapshot, Structure, Unit, UnitKind } from '../../../sdk/src';
import { inspectSite, unitActionReason } from '../../../sdk/src';
import { validAction } from './actions';
import { BotProcess } from './process';
import type { Recording } from './protocol';
import { Scheduler, type Candidate } from './scheduler';
import { layout, type Disruption, type ScenarioConfig } from './scenario-config';

const origin = { x: 1388, y: 1582, z: 210 };
const terrain = {
  name: 'offline', step: 40, width: 2400, height: 2400, columns: 61, rows: 61, waterHeight: 200,
  elevations: Array(61 * 61).fill(210),
  landmarks: { starts: [{ ...origin, slot: 1 }, { x: 300, y: 300, slot: 2 }],
    oreNodes: [{ x: 1886.56, y: 1359.06, angle: 2.35619 }, { x: 1101.67, y: 2101.53, angle: -0.7854 }] },
};
const costs = { power_plant: 800, barracks: 500, refinery: 2000, war_factory: 2000 };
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

class Scenario {
  readonly map;
  readonly events: Recovery[] = [];
  credits: number;
  private buildingIds = new Map<Snapshot['structures'][number], string>();
  private skipUntil = 0;
  private nextBuilding = 0;

  constructor(private readonly config?: ScenarioConfig, seed = 0) {
    this.map = config ? layout(config, seed) : { origin, terrain };
    this.credits = config?.credits ?? 3500;
  }

  structures: Snapshot['structures'][number][] = [];
  units: Unit[] = [];
  build?: { kind: Structure; finish: number };
  train?: { kind: UnitKind; finish: number };
  private nextId = 1;

  count(kind: Structure) { return this.structures.filter(b => b.kind === kind).length; }

  private amount(kind: Disruption) {
    switch (kind) {
      case 'power': return this.count('power_plant');
      case 'refinery': return this.count('refinery');
      case 'units': return this.units.length;
      case 'cash': return this.credits;
      default: return 0;
    }
  }

  private inject(kind: Disruption, at: number) {
    const before = this.amount(kind);
    const event = { kind, at, before, applied: before > 0 };
    this.events.push(event);
    switch (kind) {
      case 'cash': this.credits = 0; break;
      case 'gap': this.skipUntil = at + 3; event.applied = true; break;
      case 'timeout': break; // Applied to the first selected action from this frame onwards.
      case 'units': this.units.splice(0, 3); break;
      case 'power':
      case 'refinery': {
        const victims = kind === 'power' ? this.structures.filter(s => s.kind === 'power_plant')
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
    if (this.train && sequence >= this.train.finish) {
      this.units.push({ id: 'unit-' + this.nextId++, kind: this.train.kind, available: true,
        position: origin, stance: 'guard' });
      this.train = undefined;
    }
    this.credits += this.count('refinery') * (this.config?.income ?? 125);
    const event = this.config?.events.find(e => e.at === sequence);
    if (event) this.inject(event.kind, sequence);
    const owned = (kind: UnitKind) => this.units.filter(unit => unit.kind === kind).length;
    const barracks = this.structures.find(b => b.kind === 'barracks');
    return {
      source: 'demo', matchId, sequence, capturedAt: sequence * 250, mode: 'control', terrain,
      capabilities: { canBuild: true, canTrain: !!barracks, canControl: true, moveTo: true },
      units: [...this.units], structures: [...this.structures], constructionComplete: true,
      roster: { self: { id: 1, unitsComplete: true, buildingsComplete: true }, allies: [], enemies: [{ id: 2 }] },
      observedUnits: this.units.map(u => ({ id: u.id, controlId: u.id, ownership: 'local', contained: false,
        typeId: unitTypes[u.kind], position: u.position, playerId: 1 })),
      enemies: [], buildings: [
        { id: 'yard', ownership: 'local', constructionYard: true, typeId: '0x61A093F6', position: origin },
        ...this.structures.map(b => ({ id: this.buildingIds.get(b), typeId: b.kind, position: b.position,
          constructionYard: false, ownership: 'local' as const })),
      ],
      yards: [{ id: 'yard', available: true, position: origin, costs,
        queue: this.build ? [{ kind: this.build.kind, ready: this.build.finish <= sequence }] : [] }],
      producers: barracks ? [{ id: this.buildingIds.get(barracks)!,
        available: true, costs: tuition, queue: this.train ? [this.train.kind] : [] }] : [],
      economy: { complete: true, credits: this.credits, remainingQueueCost: 0,
        power: { generated: 100 * this.count('power_plant'), consumed: 25 * (this.structures.length - this.count('power_plant')) },
        owned: { peacekeeper: owned('peacekeeper'), javelin: owned('javelin') },
        queued: { peacekeeper: Number(this.train?.kind === 'peacekeeper'), javelin: Number(this.train?.kind === 'javelin') } },
    };
  }

  blocked(snapshot: Snapshot, action: Action) {
    if (action.type === 'build' || action.type === 'place') {
      if (action.buildingId !== 'yard') return 'unknown_yard';
      if (action.type === 'build') {
        if (this.build || costs[action.kind] > this.credits) return 'busy_or_insufficient_funds';
      } else if (this.build?.kind !== action.kind || this.build.finish > snapshot.sequence) return 'not_ready';
      return inspectSite(snapshot, this.map.origin, action.kind, action.position);
    }
    if (action.type === 'train') {
      const price = snapshot.producers.find(p => p.id === action.buildingId)?.costs[action.kind];
      if (!price || this.train || price > this.credits) return 'training_unavailable';
      return;
    }
    if (!('unitId' in action) || !this.units.some(u => u.id === action.unitId)
      || action.type === 'attack' || action.type === 'deploy') return 'unsupported';
    if (action.type === 'move' && action.target) return unitActionReason(snapshot, action);
  }

  apply(action: Action, sequence: number) {
    switch (action.type) {
      case 'build':
        this.credits -= costs[action.kind];
        this.build = { kind: action.kind, finish: sequence + 3 };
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
        this.credits -= tuition[kind];
        this.train = { kind, finish: sequence + 2 };
        break;
      }
      case 'move':
      case 'hold_ground':
      case 'set_stance':
        this.units = this.units.map(unit => {
          if (unit.id !== action.unitId) return unit;
          if (action.type !== 'move') return { ...unit, movement: undefined, stance: action.type === 'hold_ground' ? 'hold_ground' : action.stance };
          if (action.target) return { ...unit, position: action.target, movement: { state: 'arrived', target: action.target } };
          const d = action.direction;
          const clamp = (n: number) => Math.max(0, Math.min(2400, n));
          return { ...unit, movement: undefined, position: { x: clamp(unit.position.x + (d === 'left' ? -100 : d === 'right' ? 100 : 0)),
            y: clamp(unit.position.y + (d === 'down' ? -100 : d === 'up' ? 100 : 0)) } };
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
  const { config, interrupt, write, sample } = options;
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
      if (!game.observe(sequence) || interrupt && (sequence === 30 || sequence === 31)) {
        resetEvents = true;
        scheduler.resetTurns();
        continue;
      }
      while (delayed.length && delayed[0].due <= sequence) {
        const { event, result } = delayed.shift()!;
        event.recoveredAt = sequence;
        results.push(result);
      }
      const step = { snapshot: sequence === 1 ? snapshot : { ...snapshot, terrain: undefined },
        reuseTerrain: sequence > 1, results, resetEvents };
      resetEvents = false;
      write?.(step);
      for (const result of results) scheduler.feedback(result);
      const measureMemory = !!sample && (sequence === 1 || sequence % 25 === 0 || sequence === frames);
      const { actions, elapsedMs, rssBytes } = await worker.step(step, measureMemory);
      if (!actions.every(validAction)) throw new Error('模拟中收到无效动作');
      const candidates = scheduler.choose(actions, actions.map((_, i) => [matchId, sequence, i].join('/')),
        actions.map(action => game.blocked(snapshot, action)), snapshot.capturedAt);
      sample?.(sequence, elapsedMs, candidates, rssBytes);
      write?.({ type: 'arbitration', trace: { matchId, sequence, validatedSequence: sequence,
        validatedAt: snapshot.capturedAt, mode: 'control', elapsedMs, candidates } });
      results = candidates.map(({ action, id, selected, reason }): CommandResult => {
        if (!selected) return { id, sequence, action, status: 'skipped', reason };
        game.apply(action, sequence);
        const result = { id, sequence, action, status: 'confirmed' } as const;
        const event = game.events.find(e => e.kind === 'timeout' && !e.applied);
        if (event || timeout && sequence >= 32) {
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
    const objective = game.count('refinery') >= 2 && game.units.length >= 5;
    const recovered = game.events.every(e => e.recoveredAt !== undefined);
    const outcome = interrupt ? 'interrupted' : objective && recovered ? 'goal_met' : 'goal_missed';
    worker.end(results, !interrupt, interrupt ? undefined : 'left_match');
    await worker.waitForEnd();
    if (outcome === 'interrupted') write?.({ type: 'match_interrupted', matchId, reason: 'waiting_for_game', results });
    else write?.({ type: 'match_end', matchId, reason: 'left_match', results, simulation: outcome });
    return { matchId, outcome, structures: game.structures.length, units: game.units.length, credits: game.credits,
      refineries: game.count('refinery'), events: game.events };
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
      write, cwd, interrupt: faults && matchId === 'demo-1',
    });
    summaries.push({ matchId, outcome, structures, units, credits });
  }
  return summaries;
}
