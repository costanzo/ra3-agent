import {
  arrivalRadius,
  attackProfile,
  moveTo,
  propose,
  unitActionReason,
  validDestination,
  type Snapshot,
  type Action,
  type Point,
  type CommandResult,
  type UnitAction,
  type Vehicle,
} from '@ra3-agent/sdk';
import { Intelligence } from '../../allied-infantry-rush/src/intelligence';
import { distance, harvester } from '../../allied-infantry-rush/src/config';
import { polar, clearance } from '../../allied-infantry-rush/src/movement';
import { FireControl, alive, contacts, flying, objective, sea, water, type Fighter, type Target } from './targets';

const hp = (u: Fighter) => (u.health && u.health.max > 0 ? u.health.current / u.health.max : 1);
const heading = (a: Point, b: Point) => Math.atan2(b.y - a.y, b.x - a.x);
const around = (p: Point, angle: number, forward: number, side = 0) =>
  polar(polar(p, angle, forward), angle + Math.PI / 2, side);
const vehicle = (u: Fighter): u is Vehicle => u.kind === 'guardian' || u.kind === 'ifv' || u.kind === 'riptide';
const manual = (frame: Snapshot, u: Fighter) => frame.manualUnits?.includes(u.id);
const strength = (army: Fighter[], kind: Fighter['kind']) => army.filter(u => u.kind === kind).length;
const moving = (u: Fighter) => u.movement?.state === 'moving' || u.movement?.state === 'submitted';

function move(frame: Snapshot, u: Fighter, goal: Point, allowWater = false) {
  const ok = (point: Point) =>
    validDestination(frame, point) &&
    (allowWater || !water(frame, point)) &&
    !((u.movement?.state === 'failed' || u.movement?.state === 'stuck') && distance(u.movement.target, point) < 45);
  const point = ok(goal) ? goal : [0, 1, 2, 3, 4, 5, 6, 7].map(i => polar(goal, (i * Math.PI) / 4, 88)).find(ok);
  if (!point || (moving(u) && distance(u.movement!.target, point) < 70)) return;
  const order = moveTo(u, point);
  if (!unitActionReason(frame, order)) return order;
}

// A replacement travelling from the factory must not pull the whole column home.
function front(army: Fighter[], goal: Point, home: Point) {
  const line = army.filter(u => u.kind === 'guardian' || u.kind === 'riptide' || u.kind === 'javelin');
  line.sort((a, b) => distance(a.position, goal) - distance(b.position, goal));
  return line[Math.floor(line.length * 0.35)]?.position ?? home;
}

function slot(u: Fighter, army: Fighter[], hasTanks: boolean) {
  const row = army.filter(v => v.kind === u.kind);
  const lane = row.indexOf(u) - (row.length - 1) / 2;
  switch (u.kind) {
    case 'guardian':
      return [0, lane * 68];
    case 'riptide': {
      const index = row.indexOf(u);
      return [hasTanks ? -35 : 0, (index % 2 ? 1 : -1) * ((hasTanks ? 150 : 75) + Math.floor(index / 2) * 66)];
    }
    case 'peacekeeper':
      return [-65, lane * 53];
    case 'javelin':
      return [-116, lane * 48];
    case 'ifv':
      return [-188, lane * 85];
    case 'attack_dog':
      return [0, 0];
  }
}

export class Column {
  private readonly intel = new Intelligence(true);
  private readonly fire = new FireControl();
  private readonly repairing = new Set<string>();
  private home?: Point;
  private marching = false;
  private lastPhase = '';
  private painter?: string;
  private waypoint?: Point;
  private objective?: Point;
  private lastThreat = -Infinity;

  constructor(private readonly log: (line: string) => void) {}
  feedback(result: CommandResult) {
    this.fire.feedback(result);
  }

  private rotation(frame: Snapshot, army: Fighter[]) {
    // Retreat until actually repaired. A move receipt alone cannot put a vehicle back on duty.
    if (frame.roster?.self.unitsComplete)
      for (const id of this.repairing) if (!army.some(u => u.id === id)) this.repairing.delete(id);
    for (const u of army) {
      if (!vehicle(u)) continue;
      if (hp(u) < 0.35) this.repairing.add(u.id);
      else if (hp(u) >= 0.85) this.repairing.delete(u.id);
    }
    return army.filter(u => !this.repairing.has(u.id));
  }

  private designate(frame: Snapshot, army: Fighter[], targets: Target[]) {
    const tanks = army.filter(u => u.kind === 'guardian' && u.directAttack);
    const active = frame.vehicles?.find(u => u.kind === 'guardian' && u.alternateMode);
    // A damaged, manually controlled or busy painter may still have its beam on.
    // Wait for the old mode to clear before assigning a different tank.
    if (active && (!tanks.includes(active) || !active.available)) return { id: active.id };
    if (this.painter && tanks.some(u => !u.available && u.id === this.painter)) return { id: this.painter };
    // A beam only helps when another tank can actually fire its cannon.
    const guns = new Map<Fighter, Target>();
    for (const u of tanks) {
      if (!u.available || u.alternateMode) continue;
      const shot = this.fire.choose(frame, u, targets);
      if (shot) guns.set(u, shot.target);
    }
    const candidates = active ? [active] : tanks.filter(u => u.available && this.fire.switchable(u, true));
    // Prefer a tank beyond cannon range, preserving as many guns as possible.
    const priority = (u: Fighter) => (u.id === this.painter ? 0 : guns.has(u) ? 2 : 1);
    for (const u of candidates.sort((a, b) => priority(a) - priority(b))) {
      const own = guns.get(u);
      const shared = [...guns].flatMap(([gun, t]) =>
        gun !== u && (!own || own === t) && ('ownership' in t || t.targetKind === 'vehicle') ? [t] : [],
      );
      const shot = this.fire.choose(frame, u, shared, true);
      if (shot) return { id: u.id, order: shot.order };
    }
  }

  step(frame: Snapshot, lightPush: boolean) {
    const actions: Action[] = [];
    this.fire.begin(frame);
    this.home =
      frame.yards[0]?.position ??
      frame.buildings.find(b => b.ownership === 'local' && b.constructionYard)?.position ??
      this.home ??
      frame.structures[0]?.position;
    const home = this.home;
    if (!home) return actions;
    const info = this.intel.update(frame, home);
    const factory = frame.structures.find(b => b.kind === 'war_factory')?.position;
    const all: Fighter[] = [...(frame.vehicles ?? []), ...frame.units].filter(u => alive(u) && !manual(frame, u));
    const units = all.filter(u => u.kind !== 'attack_dog');
    const army = this.rotation(frame, units);
    const send = (order: UnitAction | undefined, id: string, priority: number, source: string) => {
      if (order && !unitActionReason(frame, order))
        actions.push(
          propose(frame, id, order, { priority, source, ...(order.type === 'attack' && { retryOnRejection: true }) }),
        );
    };
    const dog = all.find(u => u.kind === 'attack_dog');
    if (dog?.available) {
      const threat = frame.enemies.find(e => alive(e) && distance(e.position, dog.position) < 150);
      const scout = threat ? polar(dog.position, heading(threat.position, dog.position), 260) : info.scout;
      if (scout && distance(scout, dog.position) > 110) send(move(frame, dog, scout), 'scout', 70, '警犬侦察');
    }
    const defense = frame.enemies
      .filter(e => alive(e) && !harvester(e) && distance(e.position, home) < 690)
      .sort((a, b) => distance(a.position, home) - distance(b.position, home))[0];
    if (defense) this.lastThreat = frame.capturedAt;
    const safe = frame.capturedAt - this.lastThreat >= 4000;
    const tanks = strength(army, 'guardian');
    const missiles = strength(army, 'javelin');
    const acv = strength(army, 'riptide');
    const ifvs = strength(army, 'ifv');
    const baseGoal = info.destination ?? info.scout ?? home;
    const center = front(army, baseGoal, home);
    const together = army.filter(u => distance(u.position, center) < 420);
    const enough =
      strength(together, 'guardian') >= 3 &&
      strength(together, 'javelin') >= 4 &&
      strength(together, 'riptide') >= 1 &&
      strength(together, 'ifv') >= 1 &&
      strength(together, 'peacekeeper') >= 2;
    const fallback =
      lightPush &&
      strength(together, 'riptide') >= 2 &&
      strength(together, 'ifv') >= 1 &&
      strength(together, 'javelin') >= 5;
    if (!safe || (tanks < 2 && !(lightPush && acv >= 1 && ifvs >= 1)) || missiles < 2) this.marching = false;
    else if (enough || fallback) this.marching = true;

    const targets = contacts(frame, center);
    const exposed = objective(frame, targets, center);
    const goal = exposed?.position ?? baseGoal;
    const beach = water(frame, goal);
    const crossing = beach && safe && acv > 0 && (this.marching || !!info.building);
    const rally = around(home, heading(home, goal), 380);
    const route = this.marching && !beach ? goal : (defense?.position ?? rally);
    const bearing = heading(home, route);
    const towers = info.towers.filter(
      t => clearance(center, route, t.position) <= t.radius && distance(t.position, center) < t.radius + 440,
    );
    const siege = this.marching && towers.length >= 2 && (tanks < 4 || missiles < 5);
    const phase = defense
      ? '基地协防'
      : siege
        ? '塔群外重整'
        : crossing
          ? '激流渡海'
          : this.marching && !beach
            ? '装甲推进'
            : '外围集结';
    if (phase !== this.lastPhase) {
      this.log((this.lastPhase = phase));
      this.waypoint = undefined;
    }

    // Bound each advance and wait for the missile line. The game's ground routing
    // can still choose a ramp or a detour between these absolute destinations.
    const screen = army.filter(u => u.kind === 'javelin' && distance(u.position, center) < 350).length;
    if (
      !this.waypoint ||
      !this.objective ||
      distance(this.objective, route) > 120 ||
      distance(center, this.waypoint) < 155
    ) {
      this.objective = route;
      const remaining = distance(center, route);
      const step = Math.max(0, Math.min(330, remaining - 110));
      const next = around(center, heading(center, route), step);
      this.waypoint = this.marching && !beach && remaining > 440 && !water(frame, next) ? next : route;
    }
    const stage = this.waypoint;
    const advance = distance(stage, route) > 20;
    const activeTargets = targets.filter(t => !sea(frame, t));
    const painter = this.designate(frame, army, activeTargets);
    this.painter = painter?.id;
    const buildings = activeTargets.filter(t => 'ownership' in t);
    const repairing = units.filter(u => !army.includes(u));
    for (const u of units) {
      if (!u.available) continue;
      if (this.repairing.has(u.id) && !army.includes(u)) {
        const depot = factory ?? home;
        const bay = around(depot, heading(depot, home), 125, (repairing.indexOf(u) - (repairing.length - 1) / 2) * 46);
        if (distance(u.position, depot) > 155 || (moving(u) && distance(u.movement!.target, depot) > 180))
          send(move(frame, u, bay), 'service', 100, '回厂维修');
        else if (u.stance && u.stance !== 'hold_ground')
          send({ type: 'set_stance', stance: 'hold_ground', unitId: u.id }, 'service', 91, '留厂维修');
        continue;
      }
      const shooting =
        u.id === painter?.id
          ? painter.order
          : this.fire.choose(frame, u, u.kind === 'riptide' ? targets : activeTargets)?.order;
      const toggle =
        u.kind === 'guardian'
          ? u.id === this.painter
          : u.kind === 'javelin' &&
            (!shooting || shooting.targetType === 'building') &&
            !frame.enemies.some(e => alive(e) && !flying(e) && distance(e.position, u.position) < 360) &&
            !!this.fire.choose(frame, u, buildings, true);
      if (
        (u.kind === 'guardian' || u.kind === 'javelin' || u.kind === 'peacekeeper') &&
        this.fire.switchable(u, toggle) &&
        u.alternateMode !== toggle
      ) {
        send(
          { type: 'set_mode', unitId: u.id, alternate: toggle },
          'weapon',
          94,
          toggle ? (u.kind === 'guardian' ? '目标指示' : '激光锁定') : '恢复主武器',
        );
        continue;
      }
      if (shooting) {
        if (!this.fire.active(shooting)) send(shooting, 'focus', 92, '编队集火');
        continue;
      }
      const amphibious = u.kind === 'riptide' && crossing;
      if (u.stance === 'hold_ground' && (this.marching || amphibious || defense)) {
        send({ type: 'set_stance', unitId: u.id, stance: 'guard' }, 'release', 78, '归队');
        continue;
      }

      const [ahead, side] = slot(u, army, tanks > 0);
      const close = activeTargets.find(
        t =>
          !('ownership' in t) &&
          !flying(t) &&
          distance(t.position, u.position) < 370 &&
          (this.marching ? distance(t.position, center) < 510 : distance(t.position, home) < 690),
      );
      const aim = amphibious ? goal : (close?.position ?? stage);
      let point = around(stage, bearing, ahead, side);
      if (siege) {
        const tower = towers.sort((a, b) => distance(a.position, home) - distance(b.position, home))[0];
        point = around(tower.position, heading(home, tower.position), ahead - tower.radius - 110, side);
      } else if (amphibious || close || (this.marching && !advance && !beach) || defense) {
        // Approach in staggered arcs instead of aiming all vehicles at the target center.
        const preferred = u.kind === 'javelin' ? 172 : u.kind === 'peacekeeper' ? 95 : u.kind === 'ifv' ? 145 : 115;
        const limit = u.shrunk && attackProfile(u)?.orderRange;
        const reach = limit ? Math.min(preferred, Math.max(0, limit - arrivalRadius)) : preferred;
        const arc = Math.atan2(side, 240);
        point = polar(aim, heading(aim, home) + arc, reach);
      } else if (
        this.marching &&
        advance &&
        screen < 2 &&
        vehicle(u) &&
        distance(u.position, route) <= distance(center, route) + 75
      ) {
        point = around(center, bearing, 0, side);
      }
      if (water(frame, point) && !amphibious) point = water(frame, route) ? home : route;
      const walk = move(frame, u, point, amphibious);
      if (walk) send(walk, amphibious ? 'cross' : 'column', defense ? 89 : 68, phase);
      else if (
        !amphibious &&
        !this.marching &&
        !defense &&
        !moving(u) &&
        distance(u.position, point) < 55 &&
        u.stance &&
        u.stance !== 'hold_ground'
      )
        send({ type: 'set_stance', stance: 'hold_ground', unitId: u.id }, 'hold', 45, '集结固守');
    }
    return actions;
  }
}
