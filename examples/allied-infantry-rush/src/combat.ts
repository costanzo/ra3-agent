import { arrivalRadius, attackReason, movementFor, propose, terrainAt, unitActionReason, validDestination,
  type Action, type PathManager, type Point, type Snapshot, type Unit } from '@ra3-agent/sdk';
import { distance, rush } from './config';
import type { Weapons } from './weapons';

type Enemy = Snapshot['enemies'][number];
type Mission = 'defend' | 'rally' | 'attack';

function contact(unit: Unit, enemies: readonly Enemy[], range: number) {
  const preferred = unit.kind === 'peacekeeper' ? 'infantry' : 'vehicle';
  const score = (e: Enemy) => {
    const d = distance(unit.position, e.position);
    return d + (e.targetKind === preferred ? 0 : rush.contactRadius) + (d > range ? 2 * rush.contactRadius : 0);
  };
  return enemies.slice().sort((a, b) => score(a) - score(b))[0];
}

export function advance(frame: Snapshot, path: PathManager, unit: Unit, point: Point) {
  if (!frame.capabilities.moveTo) return movementFor(frame, unit, point, (u, to) => path.nextGroundStep(u.position, to));
  const failed = unit.movement?.state === 'failed' ? unit.movement.target : undefined;
  const usable = (p: Point) => validDestination(frame, p) && terrainAt(frame, p).surface !== 'water'
    && (!failed || distance(failed, p) > 30);
  // Keep the new destination stable after the host reports a failed or obstructed approach.
  if (!usable(point)) {
    const offsets = [[80, 0], [-80, 0], [0, 80], [0, -80]];
    const alternative = offsets.map(([x, y]) => ({ x: point.x + x, y: point.y + y })).find(usable);
    if (!alternative) return;
    point = alternative;
  }
  return movementFor(frame, unit, point);
}

function formation(home: Point, goal: Point, unit: Unit, index: number) {
  const length = Math.max(1, distance(home, goal));
  const dx = (goal.x - home.x) / length, dy = (goal.y - home.y) / length;
  const back = unit.kind === 'javelin' ? 70 : 0;
  const side = (index - 2) * 32;
  return { x: goal.x - dx * back - dy * side, y: goal.y - dy * back + dx * side };
}

function occupied(frame: Snapshot, point: Point) {
  return frame.enemies.some(e => (e.health?.current ?? 1) > 0 && distance(e.position, point) <= arrivalRadius);
}

// Project onto a firing arc on our side of the target. A new contact can appear
// halfway through a long move. Merely omitting another order would not stop it.
function firingMove(frame: Snapshot, path: PathManager, u: Unit, origin: Point, center: Point,
  radius: number, index: number) {
  const angle = Math.atan2(origin.y - center.y, origin.x - center.x);
  const spread = (index - (u.kind === 'peacekeeper' ? 2 : 1.5)) * 28 / radius;
  for (const offset of [0, 0.45, -0.45, 0.85, -0.85]) {
    const a = angle + spread + offset;
    const p = { x: center.x + Math.cos(a) * radius, y: center.y + Math.sin(a) * radius };
    if (distance(p, u.position) <= arrivalRadius || occupied(frame, p) || !validDestination(frame, p)
      || terrainAt(frame, p).surface === 'water') continue;
    if (u.movement?.state === 'failed' && distance(p, u.movement.target) <= arrivalRadius) continue;
    return advance(frame, path, u, p);
  }
}

function approachingArc(frame: Snapshot, u: Unit, center: Point, radius: number) {
  const end = u.movement?.target;
  if (!end || occupied(frame, end) || Math.abs(distance(end, center) - radius) > arrivalRadius) return false;
  return (end.x - center.x) * (u.position.x - center.x) + (end.y - center.y) * (u.position.y - center.y) > 0;
}

export function orders(frame: Snapshot, path: PathManager, id: string, members: Unit[], home: Point,
  mission: Mission, goal: Point, building: boolean, enemies: readonly Enemy[], refusedStances: ReadonlySet<string>,
  weapons: Weapons) {
  const actions: Action[] = [];
  const rear = members.filter(u => u.kind === 'javelin');
  const gap = rear.length ? Math.min(...rear.map(u => distance(u.position, goal))) : 0;
  const visibleBuilding = building && frame.buildings.some(b => b.ownership === 'enemy'
    && (b.health?.current ?? 1) > 0 && distance(b.position, goal) < 1);
  const slots = { peacekeeper: 0, javelin: 0, attack_dog: 0 };
  for (const u of members) {
    const index = slots[u.kind]++;
    if (!u.available || u.kind === 'attack_dog') continue;
    const radius = rush.firingDistance[u.kind], range = radius + 15;
    const direct = frame.capabilities.directAttack;
    const siege = !direct && u.kind === 'javelin' && visibleBuilding && distance(u.position, goal) <= rush.contactRadius;
    const target = mission === 'rally' || siege ? undefined : contact(u, mission === 'defend' ? enemies
      : enemies.filter(e => distance(e.position, u.position) <= rush.contactRadius), range);
    const center = target?.position ?? (building ? goal : undefined);
    const inRange = center && distance(u.position, center) <= range;
    const separated = !inRange && !target && mission === 'attack' && u.kind === 'peacekeeper'
      && gap - distance(u.position, goal) > rush.maxSeparation;
    const moving = u.movement?.state === 'moving' || u.movement?.state === 'submitted';
    const onCourse = moving && center && approachingArc(frame, u, center, radius);
    const stance = target && inRange ? 'hold_ground' : 'aggressive';
    const mode = weapons.order(frame, u, !!(siege && inRange && (!moving || u.alternateMode)));
    let action: Action | undefined;
    if (direct && target?.id && target.playerId !== undefined && !attackReason(u, target)) {
      action = { type: 'attack', unitId: u.id, playerId: target.playerId, targetId: target.id };
    } else if (!separated && center && moving && !onCourse && distance(u.position, center) <= rush.contactRadius) {
      action = firingMove(frame, path, u, u.position, center, radius, index);
    } else if (mode) {
      action = mode;
    } else if (mission !== 'rally' && !direct && u.stance && u.stance !== stance && !refusedStances.has(u.id + '/' + stance)
      && !onCourse) {
      action = { type: 'set_stance', unitId: u.id, stance };
    } else {
      if (inRange || onCourse && !separated) continue;
      if (mission === 'rally' && distance(u.position, home) <= rush.rallyRadius) continue;
      if (separated) {
        // Interrupt an outstanding long move once, then wait locally for the rear rank.
        if (u.movement?.state !== 'moving' || distance(u.position, u.movement.target) < 100) continue;
        const fraction = 70 / Math.max(70, distance(u.position, goal));
        action = advance(frame, path, u, { x: u.position.x + (goal.x - u.position.x) * fraction,
          y: u.position.y + (goal.y - u.position.y) * fraction });
      } else if (center) {
        const origin = distance(u.position, center) > rush.contactRadius && building && !target ? home : u.position;
        action = firingMove(frame, path, u, origin, center, radius, index);
      } else {
        const point = formation(home, goal, u, index);
        if (distance(u.position, point) < 55) continue;
        action = advance(frame, path, u, point);
      }
    }
    if (action && !unitActionReason(frame, action)) {
      const priority = action.type === 'set_mode' ? 85 : mission === 'defend' ? 80 : 60;
      actions.push(propose(frame, id, action, { source: id + '/' + mission, priority }));
    }
  }
  return actions;
}
