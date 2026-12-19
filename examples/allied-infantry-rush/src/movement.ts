import { arrivalRadius, movementFor, terrainAt, unitActionReason, validDestination,
  type Action, type PathManager, type Point, type Snapshot, type Unit } from '@ra3-agent/sdk';
import { distance } from './config';

export function ground(frame: Snapshot, p: Point) {
  return validDestination(frame, p) && terrainAt(frame, p).surface !== 'water';
}

export function occupied(frame: Snapshot, point: Point) {
  return frame.enemies.some(e => (e.health?.current ?? 1) > 0 && distance(e.position, point) <= arrivalRadius);
}

export function underway(u: Unit) {
  return u.movement?.state === 'moving' || u.movement?.state === 'submitted' ? u.movement.target : undefined;
}

export function polar(center: Point, angle: number, radius: number): Point {
  return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
}

export function clearance(from: Point, to: Point, p: Point) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const t = ((p.x - from.x) * dx + (p.y - from.y) * dy) / (dx * dx + dy * dy || 1);
  const fraction = Math.max(0, Math.min(t, 1));
  return distance(p, { x: from.x + dx * fraction, y: from.y + dy * fraction });
}

// Legacy direction orders move one 100-unit step, possibly away from the intended waypoint.
export function moveEnd(from: Point, action?: Action) {
  if (action?.type !== 'move') return;
  if (action.target) return action.target;
  const [dx, dy] = { up: [0, 100], down: [0, -100], left: [-100, 0], right: [100, 0] }[action.direction];
  return { x: from.x + dx, y: from.y + dy };
}

export function advance(frame: Snapshot, path: PathManager, unit: Unit, point: Point) {
  if (!frame.capabilities.moveTo) return movementFor(frame, unit, point, (u, to) => path.nextGroundStep(u.position, to));
  const failed = unit.movement?.state === 'failed' ? unit.movement.target : undefined;
  const usable = (p: Point) => ground(frame, p) && (!failed || distance(failed, p) > arrivalRadius);
  // Keep the new destination stable after the host reports a failed or obstructed approach.
  if (!usable(point)) {
    const offsets = [[80, 0], [-80, 0], [0, 80], [0, -80]];
    const alternative = offsets.map(([x, y]) => ({ x: point.x + x, y: point.y + y })).find(usable);
    if (!alternative) return;
    point = alternative;
  }
  return movementFor(frame, unit, point);
}

export function maneuver(frame: Snapshot, path: PathManager, u: Unit, p: Point, safe: (end: Point) => boolean) {
  if (!ground(frame, p) || occupied(frame, p) || !safe(p)) return;
  if (u.movement?.state === 'failed' && distance(p, u.movement.target) <= arrivalRadius) return;
  const move = advance(frame, path, u, p);
  const end = moveEnd(u.position, move);
  if (move && end && !unitActionReason(frame, move) && ground(frame, end) && !occupied(frame, end) && safe(end)) return move;
}
