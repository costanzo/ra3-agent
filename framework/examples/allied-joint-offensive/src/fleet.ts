import { gameObject, weaponProfiles, type Actor, type Point, type Snapshot } from '@ra3-agent/sdk';
import { distance, harvester } from '../../allied-infantry-rush/src/config';
import { clearance, polar } from '../../allied-infantry-rush/src/movement';
import { safeRoute, towerOf, type Tower } from '../../allied-infantry-rush/src/towers';
import { alive, flying, water, type Fighter, type Target } from '../../allied-armored-push/src/targets';
import { Combat, heading, hp, moving, stuck } from './combat';
import { passage, type Route } from './routes';

const destroyer = 'AlliedAntiNavyShipTech1';
const hydrofoil = 'AlliedAntiAirShip';
const dolphin = 'AlliedAntiNavalScout';
const carrier = 'AlliedAntiStructureShip';
const type = (u: Actor) => gameObject(u.typeId)?.template;
const airborne = (t: Target) => !('ownership' in t) && (flying(t) || t.targetKind === 'aircraft');
const vessel = (t: Target) => !('ownership' in t) && t.targetKind === 'vehicle' && !harvester(t);
const closest = <T extends { position: Point }>(rows: T[], p: Point) =>
  rows.slice().sort((a, b) => distance(a.position, p) - distance(b.position, p))[0];

export function docks(f: Snapshot) {
  const sites: Point[] = f.structures.filter(b => b.kind === 'AlliedNavalYard').map(b => b.position);
  for (const b of f.buildings)
    if (
      b.ownership === 'local' &&
      gameObject(b.typeId)?.template === 'AlliedNavalYard' &&
      !sites.some(p => distance(p, b.position) < 30)
    )
      sites.push(b.position);
  return sites;
}

function controlled(f: Snapshot, u: Actor) {
  if (!u.available || !alive(u) || f.manualUnits?.includes(u.id) || !water(f, u.position)) return false;
  if (![destroyer, hydrofoil, dolphin, carrier].includes(type(u) ?? '')) return false;
  // Actors are local command handles. When an observation is present, verify
  // the association, including a takeover under a distinct observation ID.
  const row = f.observedUnits.find(o => o.controlId === u.id || o.id === u.id);
  return (
    !row ||
    (row.ownership === 'local' &&
      row.controlId === u.id &&
      !row.contained &&
      alive(row) &&
      gameObject(row.typeId)?.template === type(u) &&
      !f.manualUnits?.includes(row.id ?? ''))
  );
}

function hazards(f: Snapshot, yards: Point[]) {
  const zones: Tower[] = yards.map(position => ({ position, radius: 155 }));
  for (const b of f.buildings) {
    if (!alive(b)) continue;
    const tower = b.ownership === 'enemy' && towerOf(b);
    if (tower) zones.push(tower);
    else if (b.ownership === 'neutral' || b.ownership === 'ally') zones.push({ position: b.position, radius: 100 });
  }
  return zones;
}

// Shortest visible water segments via the outside of the island, with local
// detours around a yard. Leaving a new unit's launch footprint is directional.
function seaStep(from: Point, goal: Point, zones: Tower[], clear: (a: Point, b: Point) => boolean) {
  if (clear(from, goal)) return goal;
  const detours = zones
    .filter(z => clearance(from, goal, z.position) < z.radius + 30)
    .flatMap(z => Array.from({ length: 8 }, (_, i) => polar(z.position, (i * Math.PI) / 4, z.radius + 65)));
  const nodes = [
    from,
    ...[510, 3300].flatMap(y => [540, 1170, 2650, 3840, 4710].map(x => ({ x, y }))),
    ...detours,
    goal,
  ];
  const costs = nodes.map(() => Infinity),
    first = new Map<number, Point>(),
    done = new Set<number>();
  costs[0] = 0;
  for (;;) {
    let i = -1;
    for (let j = 0; j < nodes.length; j++) if (!done.has(j) && costs[j] < (costs[i] ?? Infinity)) i = j;
    if (i < 0) return;
    if (i === nodes.length - 1) return first.get(i);
    done.add(i);
    for (let j = 0; j < nodes.length; j++) {
      const length = costs[i] + distance(nodes[i], nodes[j]);
      if (!done.has(j) && length < costs[j] && clear(nodes[i], nodes[j])) {
        costs[j] = length;
        first.set(j, first.get(i) ?? nodes[j]);
      }
    }
  }
}

export class Fleet {
  private readonly sweep = new Map<string, number>();
  private readonly waypoints = new Map<string, { goal: Point; via: Point }>();
  private airUntil = 0;

  reset(id: string) {
    this.sweep.delete(id);
    this.waypoints.delete(id);
  }

  private search(r: Route, u: Actor | Fighter) {
    const west = r.home.x < r.enemy.x;
    const points = [
      r.middle,
      r.sea[4],
      { x: west ? 4710 : 540, y: 1920 },
      west ? { x: 2714, y: 2865 } : { x: 2650, y: 850 },
    ];
    let index = this.sweep.get(u.id) ?? 0;
    if (distance(u.position, points[index]) < 130) {
      index = (index + 1) % points.length;
      this.sweep.set(u.id, index);
    }
    return points[index];
  }

  step(f: Snapshot, r: Route, cars: Fighter[], offshore: Target[], orders: Combat, launch: boolean) {
    const yards = docks(f);
    const zones = hazards(f, yards);
    const ships = (f.actors ?? []).filter(u => controlled(f, u));
    const column = cars.filter(u => u.available && water(f, u.position));
    const lead = ships.find(u => type(u) === destroyer && hp(u) >= 0.35);
    const vanguard = closest(column, r.sea[4]);
    const anchor = lead ?? vanguard ?? ships.find(u => type(u) === dolphin);
    const dock = yards[0] ?? r.dock;
    const guard = anchor?.position ?? dock;
    const allies = [
      guard,
      dock,
      ...column.map(u => u.position),
      ...ships.filter(u => type(u) !== hydrofoil).map(u => u.position),
    ];
    const near = (t: Target) => Math.min(...allies.map(p => distance(t.position, p)));
    const contacts = offshore.filter(
      t => !airborne(t) && ('ownership' in t ? t.ownership === 'enemy' : t.targetable !== false),
    );
    const threat = contacts.filter(t => vessel(t) && near(t) < 550).sort((a, b) => near(a) - near(b))[0];
    const target = threat ?? contacts[0];
    const aircraft = f.enemies
      .filter(e => alive(e) && airborne(e) && e.targetable !== false && near(e) < 650)
      .sort((a, b) => near(a) - near(b))[0];
    if (aircraft) this.airUntil = f.capturedAt + 6500;

    const sail = (u: Fighter | Actor, goal: Point, source: string, priority = 69) => {
      if (stuck(u) && distance(u.movement!.target, goal) <= 45) {
        const offset = [1, -1, 0, 2]
          .map(k => polar(goal, (k * Math.PI) / 2, 75))
          .find(
            p =>
              distance(p, u.movement!.target) > 45 &&
              safeRoute(u.position, p, zones) &&
              passage(f, u.position, p, 'water'),
          );
        if (!offset) return;
        goal = offset;
      }
      const clear = (a: Point, b: Point) =>
        (!stuck(u) || distance(u.movement!.target, b) > 45) && safeRoute(a, b, zones) && passage(f, a, b, 'water');
      let next = this.waypoints.get(u.id);
      if (
        !next ||
        distance(next.goal, goal) > 55 ||
        distance(u.position, next.via) < 55 ||
        !clear(u.position, next.via)
      ) {
        const via = seaStep(u.position, goal, zones, clear);
        if (!via) return;
        next = { goal, via };
        this.waypoints.set(u.id, next);
      }
      orders.walk(u, next.via, 'sea', priority, source, 'sea');
    };
    const ring = (p: Point, angle: number, radius: number) =>
      [0, 1, -1, 2, -2, 3, -3, 4]
        .map(n => polar(p, angle + (n * Math.PI) / 4, radius))
        .find(q => water(f, q) && zones.every(z => distance(q, z.position) >= z.radius));
    const approach = (u: Fighter | Actor, t: Target, reach: number, source: string, escort = false) => {
      const gap = distance(u.position, t.position);
      if (gap <= reach && (reach < 500 || gap > 300)) {
        if (moving(u) && distance(u.movement!.target, t.position) > reach)
          orders.send({ type: 'stop', unitId: u.id }, 'sea-hold', 84, '进入射程，停止巡弋');
        return;
      }
      // Offset the second destroyer from the lead, never from its own changing heading.
      const bearing = escort ? heading(t.position, guard) + Math.PI / 3 : heading(t.position, u.position);
      const goal = ring(t.position, bearing, reach * 0.78);
      if (goal) sail(u, goal, source, threat ? 86 : 73);
    };
    for (const u of ships) {
      const kind = type(u);
      const foil = kind === hydrofoil;
      const escort = kind === destroyer && lead !== u;
      if (hp(u) < 0.35) {
        const point = ring(dock, heading(r.home, dock), 240);
        if (point) sail(u, point, '受损舰艇撤回船坞', 95);
        continue;
      }
      const jam =
        foil &&
        f.capturedAt >= this.airUntil &&
        !!threat &&
        distance(u.position, threat.position) < (u.alternateMode ? 380 : 280);
      if (
        (foil || kind === destroyer) &&
        u.alternateMode !== jam &&
        orders.fire.switchable(u, jam) &&
        orders.send(
          { type: 'set_mode', unitId: u.id, alternate: jam },
          'ship-guns',
          aircraft ? 96 : 79,
          jam ? '干扰来袭舰艇' : '恢复舰炮与防空',
        )
      )
        continue;
      if (
        u.stance === 'hold_fire' &&
        orders.send({ type: 'set_stance', unitId: u.id, stance: 'guard' }, 'ship-guard', 80, '恢复舰艇警戒')
      )
        continue;
      if (foil) {
        if (jam && threat && u.alternateMode) {
          approach(u, threat, 300, '水翼船保持干扰距离');
          continue;
        }
        const origin = aircraft
          ? allies.reduce((a, b) => (distance(a, aircraft.position) < distance(b, aircraft.position) ? a : b))
          : guard;
        const face = aircraft?.position ?? threat?.position ?? target?.position ?? r.sea[4];
        const point = ring(origin, heading(origin, face) + (aircraft ? 0 : Math.PI * 0.68), aircraft ? 190 : 155);
        if (point) sail(u, point, aircraft ? '水翼船防空拦截' : '水翼船侧后护航', aircraft ? 94 : 72);
        continue;
      }
      // The native actor has movement and mode controls but no targeted fire.
      // XML reach only chooses a firing position, never claims a hit.
      if (target) {
        const profiles = weaponProfiles(u, {
          ...target,
          targetKind: 'ownership' in target ? 'building' : target.targetKind,
          domain: target.weaponMode === '潜航' ? 'submerged' : 'water',
        });
        const reach = Math.max(0, ...profiles.map(p => p.range));
        if (reach) {
          approach(u, target, reach, threat ? '拦截敌舰' : '压制海上目标', escort);
          continue;
        }
      }
      if (kind === destroyer && launch && vanguard) {
        const point = ring(vanguard.position, heading(vanguard.position, r.sea[4]) + (escort ? Math.PI / 3 : 0), 145);
        if (point) sail(u, point, '驱逐舰掩护激流', 74);
      } else if (escort) {
        const point = ring(guard, heading(guard, r.sea[4]) + Math.PI / 2, 160);
        if (point) sail(u, point, '驱逐舰侧翼掩护');
      } else if (kind === carrier && lead) {
        const point = ring(guard, heading(guard, dock), 410);
        if (point) sail(u, point, '航母后列跟进');
      } else sail(u, this.search(r, u), kind === dolphin ? '海豚前出侦察' : '外海巡弋');
    }
    return {
      anchor,
      engaged: !!anchor && !!(threat || aircraft),
      sail,
      join: (u: Fighter) => {
        if (target) approach(u, target, 145, '激流协同截击');
        else sail(u, this.search(r, u), '激流海上搜索');
      },
    };
  }
}
