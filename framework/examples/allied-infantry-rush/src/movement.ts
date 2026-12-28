import {
  arrivalRadius,
  movementFor,
  terrainAt,
  unitActionReason,
  validDestination,
  type Point,
  type Snapshot,
  type Unit,
} from '@ra3-agent/sdk';
import { distance, harvester, rush } from './config';

export function ground(frame: Snapshot, p: Point) {
  return validDestination(frame, p) && terrainAt(frame, p).surface !== 'water';
}

export function occupied(frame: Snapshot, point: Point) {
  return frame.enemies.some(e => (e.health?.current ?? 1) > 0 && distance(e.position, point) <= arrivalRadius);
}

export function underway(u: Unit) {
  return u.movement?.state === 'moving' || u.movement?.state === 'submitted' ? u.movement.target : undefined;
}

export function obstructed(u: Unit, p: Point) {
  const m = u.movement;
  return (m?.state === 'failed' || m?.state === 'stuck') && distance(p, m.target) <= arrivalRadius;
}

export function polar(center: Point, angle: number, radius: number): Point {
  return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
}

export function clearance(from: Point, to: Point, p: Point) {
  const dx = to.x - from.x,
    dy = to.y - from.y;
  const t = ((p.x - from.x) * dx + (p.y - from.y) * dy) / (dx * dx + dy * dy || 1);
  const fraction = Math.max(0, Math.min(t, 1));
  return distance(p, { x: from.x + dx * fraction, y: from.y + dy * fraction });
}

export function clearRetreat(enemies: Snapshot['enemies'], from: Point, to: Point, partial = false) {
  return enemies.every(e => {
    if ((e.health?.current ?? 1) <= 0) return true;
    // A short emergency exit between towers may not reach the full harvester margin.
    const margin = harvester(e)
      ? partial
        ? rush.dodge.halfWidth
        : rush.harvester.halfWidth
      : e.targetKind === 'vehicle'
        ? rush.dodge.halfWidth
        : arrivalRadius;
    const start = distance(from, e.position);
    const exit = partial ? Math.min(margin, start + arrivalRadius) : margin;
    return distance(to, e.position) > exit && clearance(from, to, e.position) >= Math.min(start, margin) - 0.01;
  });
}

export function advance(frame: Snapshot, unit: Unit, point: Point) {
  const usable = (p: Point) => ground(frame, p) && !obstructed(unit, p);
  // Keep the new destination stable after the host reports a failed or obstructed approach.
  if (!usable(point)) {
    const offsets = [
      [80, 0],
      [-80, 0],
      [0, 80],
      [0, -80],
    ];
    const alternative = offsets.map(([x, y]) => ({ x: point.x + x, y: point.y + y })).find(usable);
    if (!alternative) return;
    point = alternative;
  }
  return movementFor(frame, unit, point);
}

export function maneuver(frame: Snapshot, u: Unit, p: Point, safe: (end: Point) => boolean) {
  if (!ground(frame, p) || occupied(frame, p) || !safe(p)) return;
  if (obstructed(u, p)) return;
  const move = advance(frame, u, p);
  const end = move?.target;
  if (move && end && !unitActionReason(frame, move) && ground(frame, end) && !occupied(frame, end) && safe(end))
    return move;
}
