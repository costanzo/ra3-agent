import {
  arrivalRadius,
  propose,
  unitActionReason,
  type Action,
  type PathManager,
  type Point,
  type Snapshot,
  type Unit,
} from '@ra3-agent/sdk';
import { distance, rush } from './config';
import { clearance, clearRetreat, maneuver, moveEnd, polar, underway } from './movement';
import type { Weapons } from './weapons';

export type Tower = { position: Point; radius: number };
const normal = new Set(['0x89AE48EA', '0xA459EF98', '0xEE3E07BD', '0xE980BF64', '0x4DF5F9C1']);
const heavy = new Set(['0x2D795EEA', '0x69B62705', '0xFA1F6466', '0x9ED00335']);

export function towerOf(b: Snapshot['buildings'][number]): Tower | undefined {
  const type = b.typeId ?? '';
  const radius = heavy.has(type) ? rush.tower.heavyRadius : normal.has(type) ? rush.tower.radius : 0;
  if (radius) return { position: b.position, radius };
}

export function nearTower(p: Point, t: Tower) {
  return distance(p, t.position) <= t.radius + rush.tower.buffer + 65;
}

// A unit already in danger may move out, but must not cut deeper through the circle.
export function safeRoute(from: Point, to: Point, towers: Tower[]) {
  return towers.every(t => {
    const before = distance(from, t.position);
    return (
      clearance(from, to, t.position) >= Math.min(before, t.radius) - 0.01 &&
      (before >= t.radius || distance(to, t.position) > before)
    );
  });
}

export function siegeGroup(frame: Snapshot, towers: Tower[], goal: Point | undefined, attackers: Unit[]) {
  if (!goal) return;
  const tower = towers.find(t => distance(t.position, goal) < 1);
  if (
    !tower ||
    !frame.buildings.some(
      b => b.ownership === 'enemy' && towerOf(b) && (b.health?.current ?? 1) > 0 && distance(b.position, goal) < 1,
    )
  )
    return;
  const others = towers.filter(t => t !== tower);
  const supported = others.some(t => distance(t.position, tower.position) < t.radius + rush.firingDistance.javelin);
  const needed = rush.tower.minGunners + Number(supported || tower.radius === rush.tower.heavyRadius);
  // A gunner dodging or engaging armor cannot support a lock on the tower.
  const gunners = attackers.filter(u => {
    if (
      u.kind !== 'javelin' ||
      (u.health && u.health.current < u.health.max * rush.tower.minHealth) ||
      !nearTower(u.position, tower) ||
      (!u.available && !underway(u) && !u.alternateMode)
    )
      return false;
    if (
      frame.enemies.some(
        e =>
          e.targetKind === 'vehicle' &&
          (e.health?.current ?? 1) > 0 &&
          distance(e.position, u.position) <= rush.firingDistance.javelin + 15,
      )
    )
      return false;
    const angle = Math.atan2(u.position.y - tower.position.y, u.position.x - tower.position.x);
    const end = polar(tower.position, angle, rush.firingDistance.javelin);
    return others.every(t => clearance(u.position, end, t.position) >= t.radius);
  });
  // Even an authorized group must not run through the target to get to the far side.
  const inner = { position: tower.position, radius: rush.firingDistance.javelin - arrivalRadius };
  if (gunners.length >= needed) return { gunners, zones: [...others, inner] };
}

function waypoint(frame: Snapshot, path: PathManager, u: Unit, risk: Tower, zones: Tower[], toward?: Point) {
  const { position: from } = u;
  const angle = Math.atan2(from.y - risk.position.y, from.x - risk.position.x);
  const radius = risk.radius + rush.tower.buffer;
  const flank = toward && distance(toward, risk.position) >= risk.radius;
  // Fan out on the near side. If the objective lies beyond the circle, seek a shorter safe leg around it.
  const options = [0, 0.42, -0.42, 0.84, -0.84, 1.26, -1.26, 1.65, -1.65].map(a =>
    polar(risk.position, angle + a, radius),
  );
  // The only safe exit between two towers may be perpendicular to their connecting line.
  if (distance(from, risk.position) < risk.radius) {
    options.push(polar(from, angle + Math.PI / 2, radius), polar(from, angle - Math.PI / 2, radius));
  }
  if (toward && !flank) {
    const spread = Math.atan2(toward.y - risk.position.y, toward.x - risk.position.x);
    if (Math.cos(spread - angle) > 0.8) options.unshift(polar(risk.position, spread, radius));
  }
  if (flank) options.sort((a, b) => distance(a, toward) - distance(b, toward));
  for (const p of options) {
    if (flank && distance(p, toward) >= distance(from, toward)) continue;
    const action = maneuver(
      frame,
      path,
      u,
      p,
      end => safeRoute(from, end, zones) && (!!toward || clearRetreat(frame.enemies, from, end)),
    );
    if (action) return action;
  }
  // Pinned between towers and a vehicle, a short leg may be the only clear exit.
  // Keep increasing the distance to every tower already in range, then replan.
  if (!toward && distance(from, risk.position) < risk.radius) {
    const free = (p: Point) => safeRoute(from, p, zones) && clearRetreat(frame.enemies, from, p, true);
    const directions = Array.from({ length: 24 }, (_, i) => angle + (i * Math.PI) / 12);
    for (const t of zones) {
      const away = Math.atan2(from.y - t.position.y, from.x - t.position.x);
      directions.push(away + Math.PI / 2, away - Math.PI / 2);
    }
    for (const step of [rush.underFire.fallBack, 85, 60, arrivalRadius + 15]) {
      for (const a of directions) {
        const move = maneuver(frame, path, u, polar(from, a, step), free);
        if (move) return move;
      }
    }
  }
}

// Check existing orders as well as new ones. Omitting a move does not cancel an earlier charge.
export function guardTowers(
  frame: Snapshot,
  path: PathManager,
  u: Unit,
  plan: Action | undefined,
  towers: Tower[],
  siege: ReturnType<typeof siegeGroup>,
  weapons: Weapons,
  refused: ReadonlySet<string>,
) {
  if (!towers.length) return plan;
  const zones = siege?.gunners.includes(u) ? siege.zones : towers;
  const from = u.position,
    old = underway(u),
    next = moveEnd(from, plan);
  const blocked = (p?: Point) => p && !safeRoute(from, p, zones);
  const inside = zones.find(t => distance(from, t.position) < t.radius);
  const urgent = !!inside || blocked(old);
  const risk =
    inside ??
    zones
      .filter(t => [old, next].some(p => p && clearance(from, p, t.position) < t.radius))
      .sort((a, b) => distance(from, a.position) - distance(from, b.position))[0];

  if (risk && (urgent || blocked(next))) {
    if (
      urgent &&
      plan &&
      next &&
      !blocked(next) &&
      clearRetreat(frame.enemies, from, next) &&
      zones.every(t => distance(next, t.position) >= t.radius)
    ) {
      return propose(frame, 'tower-retreat', plan, { priority: 95 });
    }
    const toward = !urgent ? next : undefined;
    const waiting =
      !urgent &&
      distance(from, risk.position) <= risk.radius + rush.tower.buffer + arrivalRadius &&
      (!toward || distance(toward, risk.position) < risk.radius);
    // A previous move away from the tower may still lead straight into a new enemy.
    const escaping =
      old &&
      !blocked(old) &&
      clearRetreat(frame.enemies, from, old) &&
      zones.every(t => distance(old, t.position) >= t.radius);
    if (!waiting && !escaping) {
      const move = waypoint(frame, path, u, risk, zones, toward);
      if (move) return propose(frame, urgent ? 'tower-retreat' : 'tower-stage', move, { priority: urgent ? 95 : 65 });
    }
    const mode = weapons.order(frame, u, false);
    if (mode) return propose(frame, 'tower-cover', mode, { priority: 85 });
  } else if (plan || u.kind !== 'attack_dog' || !zones.some(t => nearTower(from, t))) return plan;

  const hold = { type: 'set_stance', unitId: u.id, stance: 'hold_ground' } as const;
  if (!refused.has(u.id + '/hold_ground') && !unitActionReason(frame, hold)) {
    return propose(frame, 'tower-cover', hold, { priority: 78 });
  }
}
