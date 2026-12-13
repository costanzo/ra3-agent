import type { Action, CommandResult, Snapshot, Structure, Unit, UnitKind } from '../../../sdk/src';
import { inspectSite } from '../../../sdk/src';
import { validAction } from './actions';
import { BotProcess } from './process';
import type { Recording } from './protocol';
import { Scheduler } from './scheduler';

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
class Scenario {
  credits = 3500;
  structures: Snapshot['structures'][number][] = [];
  units: Unit[] = [];
  build?: { kind: Structure; finish: number };
  train?: { kind: UnitKind; finish: number };
  private nextId = 1;

  count(kind: Structure) { return this.structures.filter(b => b.kind === kind).length; }

  advance(matchId: string, sequence: number): Snapshot {
    if (this.train && sequence >= this.train.finish) {
      this.units.push({ id: 'unit-' + this.nextId++, kind: this.train.kind, available: true,
        position: origin, stance: 'guard' });
      this.train = undefined;
    }
    this.credits += this.count('refinery') * 125;
    const owned = (kind: UnitKind) => this.units.filter(unit => unit.kind === kind).length;
    const barracks = !!this.count('barracks');
    return {
      source: 'demo', matchId, sequence, capturedAt: sequence * 250, mode: 'control', terrain,
      capabilities: { canBuild: true, canTrain: barracks, canControl: true },
      units: [...this.units], structures: [...this.structures], constructionComplete: true,
      roster: { self: { id: 1, unitsComplete: true, buildingsComplete: true }, allies: [], enemies: [{ id: 2 }] },
      observedUnits: this.units.map(u => ({ id: u.id, controlId: u.id, ownership: 'local', contained: false,
        typeId: unitTypes[u.kind], position: u.position, playerId: 1 })),
      enemies: [], buildings: [
        { id: 'yard', ownership: 'local', constructionYard: true, typeId: '0x61A093F6', position: origin },
        ...this.structures.map(({ kind, position }, i) => ({ id: 'b' + i, typeId: kind, position,
          constructionYard: false, ownership: 'local' as const })),
      ],
      yards: [{ id: 'yard', available: true, position: origin, costs,
        queue: this.build ? [{ kind: this.build.kind, ready: this.build.finish <= sequence }] : [] }],
      producers: barracks ? [{ id: 'b' + this.structures.findIndex(b => b.kind === 'barracks'),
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
      return inspectSite(snapshot, origin, action.kind, action.position);
    }
    if (action.type === 'train') {
      const price = snapshot.producers.find(p => p.id === action.buildingId)?.costs[action.kind];
      if (!price || this.train || price > this.credits) return 'training_unavailable';
      return;
    }
    if (!('unitId' in action) || !this.units.some(u => u.id === action.unitId)
      || action.type === 'attack' || action.type === 'deploy') return 'unsupported';
  }

  apply(action: Action, sequence: number) {
    switch (action.type) {
      case 'build':
        this.credits -= costs[action.kind];
        this.build = { kind: action.kind, finish: sequence + 3 };
        break;
      case 'place':
        this.structures.push({ kind: action.kind, position: action.position });
        this.build = undefined;
        break;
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
          if (action.type !== 'move') return { ...unit, stance: action.type === 'hold_ground' ? 'hold_ground' : action.stance };
          const d = action.direction;
          const clamp = (n: number) => Math.max(0, Math.min(2400, n));
          return { ...unit, position: { x: clamp(unit.position.x + (d === 'left' ? -100 : d === 'right' ? 100 : 0)),
            y: clamp(unit.position.y + (d === 'down' ? -100 : d === 'up' ? 100 : 0)) } };
        });
    }
  }
}

export async function simulate(entry: string, write: (row: Recording) => void, faults = false, cwd?: string) {
  const summaries = [];
  for (const matchId of ['demo-1', 'demo-2']) {
    const worker = new BotProcess(entry, undefined, cwd);
    const game = new Scenario();
    const scheduler = new Scheduler();
    let results: CommandResult[] = [];
    let resetEvents = false;
    let timeout = faults && matchId === 'demo-1';
    try {
      for (let sequence = 1; sequence <= 100; sequence++) {
        const snapshot = game.advance(matchId, sequence);
        // No decisions while disconnected or stale. Resume on a new event baseline.
        if (faults && matchId === 'demo-1' && (sequence === 30 || sequence === 31)) {
          resetEvents = true;
          scheduler.resetTurns();
          continue;
        }
        const step = { snapshot: sequence === 1 ? snapshot : { ...snapshot, terrain: undefined },
          reuseTerrain: sequence > 1, results, resetEvents };
        resetEvents = false;
        write(step);
        for (const result of results) scheduler.feedback(result);
        const { actions } = await worker.step(step);
        if (!actions.every(validAction)) throw new Error('模拟中收到无效动作');
        const candidates = scheduler.choose(actions, actions.map((_, i) => [matchId, sequence, i].join('/')),
          actions.map(action => game.blocked(snapshot, action)), snapshot.capturedAt);
        write({ type: 'arbitration', trace: { matchId, sequence, validatedSequence: sequence,
          validatedAt: snapshot.capturedAt, mode: 'control', elapsedMs: 0, candidates } });
        results = candidates.map(({ action, id, selected, reason }): CommandResult => {
          if (!selected) return { id, sequence, action, status: 'skipped', reason };
          game.apply(action, sequence);
          if (timeout && sequence >= 32) {
            timeout = false;
            return { id, sequence, action, status: 'unknown', reason: 'observation_timeout' };
          }
          return { id, sequence, action, status: 'confirmed' };
        });
      }
      const interrupted = faults && matchId === 'demo-1';
      const objective = game.count('refinery') >= 2 && game.units.length >= 5;
      const outcome = interrupted ? 'interrupted' : objective ? 'goal_met' : 'goal_missed';
      summaries.push({ matchId, outcome, structures: game.structures.length, units: game.units.length, credits: game.credits });
      if (outcome === 'interrupted') write({ type: 'match_interrupted', matchId, reason: 'waiting_for_game', results });
      else write({ type: 'match_end', matchId, reason: 'left_match', results, simulation: outcome });
      worker.end(results, !interrupted, interrupted ? undefined : 'left_match');
    } finally { worker.end(); }
  }
  return summaries;
}
