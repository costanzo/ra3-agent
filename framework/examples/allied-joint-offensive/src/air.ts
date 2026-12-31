import {
  createWorld,
  gameObject,
  propose,
  type Action,
  type CommandResult,
  type Point,
  type Snapshot,
} from '@ra3-agent/sdk';
import { AirWing } from '../../allied-air-rush/src/air';
import { alive, armor, factory, infantryProducer, seaRank, Threats, warrior } from '../../allied-air-rush/src/threats';
import { distance, harvester } from '../../allied-infantry-rush/src/config';

export interface Support {
  home: Point;
  front: Point;
  flank?: Point;
  defending: boolean;
  preferFlank: boolean;
  naval: boolean;
}

type Target = Snapshot['enemies'][number] | Snapshot['buildings'][number];
const fighter = 'AlliedFighterAircraft';
function tankBuster(e: Snapshot['enemies'][number]) {
  const type = gameObject(e.typeId)?.template;
  return type === 'JapanAntiVehicleInfantry' || type === 'JapanAntiVehicleInfantry_Ambush';
}
const key = (t: Target) => [t.playerId, 'ownership' in t ? 'building' : 'unit', t.id].join('/');

export class Air {
  private readonly wing: AirWing;
  private readonly threats = new Threats();
  private readonly seen = new Set<string>();
  private readonly passes = new Map<string, { target: string; at: number; hp: number }>();
  private readonly intercepts = new Map<string, { target?: string; after: number }>();
  private readonly received = new Map<string, number>();
  private unavailableSince?: number;
  private stalled = false;
  private now = 0;
  blocked = false;
  losses = 0;
  success = false;

  constructor(private readonly log: (line: string) => void) {
    this.wing = new AirWing(log);
  }

  feedback(result: CommandResult) {
    const { action, status } = result;
    const task = action.task;
    if (!task || !['intercept', 'sortie', 'recall'].includes(task.id) || !('unitId' in action)) return;
    const id = action.unitId;
    if (task.expiresAt <= (this.received.get(id) ?? -Infinity)) return;
    const skipped = status === 'skipped' && result.retryable !== false;
    if (!skipped) this.received.set(id, task.expiresAt);
    if (task.id !== 'intercept') {
      this.wing.feedback(result);
      return;
    }
    if (skipped) return;
    if (status === 'rejected' || status === 'skipped') {
      this.intercepts.set(id, { after: this.now + 4000 });
    } else if (action.type === 'attack') {
      this.intercepts.set(id, {
        target: [action.playerId, action.targetType, action.targetId].join('/'),
        after: status === 'unknown' ? Infinity : this.now + 8000,
      });
    } else this.intercepts.set(id, { after: this.now + 10000 });
  }

  step(frame: Snapshot, plan: Support, world = createWorld(frame)): Action[] {
    const now = (this.now = frame.capturedAt);
    this.threats.update(frame);
    const bombers = world.self.units.ofType('vindicator').filter(alive);
    const fighters = world.self.units.ofType(fighter).filter(alive);
    for (const p of [...bombers, ...fighters]) if (p.id) this.seen.add(p.id);
    if (
      world.self.unitsComplete &&
      (world.self.unitCount === undefined || world.self.unitCount === world.self.units.count)
    )
      this.losses = Math.max(this.losses, this.seen.size - bombers.count - fighters.count);
    if (
      bombers.exists &&
      !frame.aircraft?.some(p => p.available && p.directAttack && !frame.manualUnits?.includes(p.id))
    )
      this.unavailableSince ??= now;
    else this.unavailableSince = undefined;
    for (const id of frame.manualUnits ?? []) this.intercepts.delete(id);

    const { front, home, flank, defending, preferFlank, naval } = plan;
    const bases = [home, ...frame.structures.filter(b => b.kind === 'refinery').map(b => b.position)];
    const producers = frame.structures.filter(
      b => b.kind === 'barracks' || b.kind === 'war_factory' || b.kind === 'airfield',
    );
    const atHome = (t: Target) => bases.some(p => distance(p, t.position) <= 650);
    const rear = (t: Target) => (flank && preferFlank ? distance(flank, t.position) : Infinity);
    const gap = (t: Target) => Math.min(distance(front, t.position), rear(t));
    const warriors = frame.enemies.filter(e => warrior(e) && e.targetable !== false);
    const offshore = this.threats.offshore;
    let outbound: Point | undefined;
    const actions = this.wing.step(frame, this.threats, {
      gap,
      stalled: () => {
        this.stalled = true;
      },
      track: (plane, target, phase) => {
        this.stalled = false;
        if (phase === 'outbound') outbound = target.position;
        // Damage while over the target is evidence for reinforcement, not kill attribution.
        const previous = this.passes.get(plane.id);
        const hp = target.health!.current;
        if (
          !this.success &&
          phase === 'pass' &&
          previous?.target === key(target) &&
          now - previous.at <= 1200 &&
          distance(plane.position, target.position) < 275 &&
          hp < previous.hp
        ) {
          this.success = true;
          this.log('轰炸机通过目标时观察到掉血，可增派第二架');
        }
        this.passes.set(plane.id, { target: key(target), at: now, hp });
      },
      rank: t => {
        const building = 'ownership' in t;
        const tank = !building && armor(t);
        const antiTank = !building && tankBuster(t);
        const crowd =
          !building && warrior(t) && warriors.filter(w => distance(t.position, w.position) < 120).length >= 3;
        if ((tank || crowd) && atHome(t)) return tank ? 0 : 1;
        if (antiTank && (atHome(t) || producers.some(b => distance(b.position, t.position) <= 350))) return 1;
        if (defending || (outbound && distance(outbound, t.position) > 500)) return Infinity;
        if (tank && rear(t) < 500) return 2;
        const sea = building && offshore.includes(t);
        if (naval && sea) return 4 + seaRank(t);
        const mine = building && seaRank(t) === 0;
        if (rear(t) < 650 && (mine || harvester(t))) return harvester(t) ? 8 : 9;
        if (tank && gap(t) < 500) return preferFlank ? 10 : 2;
        if (antiTank && gap(t) < 400) return preferFlank ? 10 : 2;
        if (crowd && gap(t) < 500) return preferFlank ? 11 : 3;
        if (sea) return 12 + seaRank(t);
        if (gap(t) > 500) return Infinity;
        if (!building) return harvester(t) ? 17 : Infinity;
        if (factory(t)) return 16;
        if (mine || infantryProducer(t)) return 18;
        return t.constructionYard ? 19 : Infinity;
      },
    });
    this.blocked =
      this.stalled ||
      this.threats.airDenied ||
      (this.unavailableSince !== undefined && now - this.unavailableSince >= 4000);

    // Apollos are actors. Only pursue a visible aircraft threatening a supported group.
    const contacts = frame.enemies
      .filter(e => (e.airborne || e.targetKind === 'aircraft') && (atHome(e) || (!defending && gap(e) <= 750)))
      .sort((a, b) => Number(atHome(b)) - Number(atHome(a)) || gap(a) - gap(b));
    for (const unit of fighters.available) {
      const id = unit.control.id;
      const mission = this.intercepts.get(id);
      if (mission && !mission.target && now < mission.after) continue;
      const target = (unit.healthPercentage ?? 0) >= 0.3 && contacts.find(e => unit.canAttack(e));
      if (target && mission?.target === key(target) && now < mission.after) continue;
      const action = target ? unit.attack(target) : mission?.target && unit.useAbility('return');
      if (action) actions.push(propose(frame, 'intercept', action, { priority: 97, ttlMs: 500 }));
    }
    return actions;
  }
}
