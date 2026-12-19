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
import { distance, harvester, rush } from './config';
import { advance, ground, obstructed, occupied, underway } from './movement';
import { nearTower, type Tower } from './towers';
import { respond } from './response';
import type { Weapons } from './weapons';

type Enemy = Snapshot['enemies'][number];
type Mission = 'defend' | 'rally' | 'attack';

function contact(frame: Snapshot, unit: Unit, enemies: readonly Enemy[], range: number, weapons: Weapons) {
  const preferred = unit.kind === 'peacekeeper' ? 'infantry' : 'vehicle';
  const score = (e: Enemy) => {
    const d = distance(unit.position, e.position);
    return d + (e.targetKind === preferred ? 0 : rush.contactRadius) + (d > range ? 2 * rush.contactRadius : 0);
  };
  if (frame.source === 'native' && unit.directAttack && frame.capabilities.directAttack) {
    const legal = enemies.filter(e => weapons.attack(frame, unit, e));
    // Give gunners a common ordering independent of their individual positions.
    // Finish one harvester before splitting fire across equally reachable armor.
    if (unit.kind === 'javelin') {
      const armor = legal
        .filter(e => e.targetKind === 'vehicle')
        .sort(
          (a, b) =>
            Number(harvester(b)) - Number(harvester(a)) ||
            a.health!.current - b.health!.current ||
            Number(a.id) - Number(b.id),
        );
      if (armor.length) return armor[0];
    }
    if (legal.length) return legal.sort((a, b) => score(a) - score(b))[0];
  }
  return enemies.slice().sort((a, b) => score(a) - score(b))[0];
}

function formation(home: Point, goal: Point, unit: Unit, index: number) {
  const length = Math.max(1, distance(home, goal));
  const dx = (goal.x - home.x) / length,
    dy = (goal.y - home.y) / length;
  const back = unit.kind === 'javelin' ? 70 : 0;
  const side = (index - 2) * 32;
  return { x: goal.x - dx * back - dy * side, y: goal.y - dy * back + dx * side };
}

// Project onto a firing arc on our side of the target. A new contact can appear
// halfway through a long move. Merely omitting another order would not stop it.
function firingMove(
  frame: Snapshot,
  path: PathManager,
  u: Unit,
  origin: Point,
  center: Point,
  radius: number,
  index: number,
  towers: Tower[],
) {
  const angle = Math.atan2(origin.y - center.y, origin.x - center.x);
  const spread = ((index - (u.kind === 'peacekeeper' ? 2 : 1.5)) * 28) / radius;
  // An exposed building can still have its near firing arc covered by a neighboring tower.
  const nearby = towers.filter(
    t => distance(t.position, center) >= t.radius && distance(t.position, center) < t.radius + radius,
  );
  const offsets = [0, 0.45, -0.45, 0.85, -0.85];
  if (nearby.length) offsets.push(1.3, -1.3, 1.8, -1.8, 2.4, -2.4);
  let fallback: Point | undefined;
  for (const offset of offsets) {
    const a = angle + spread + offset;
    const p = { x: center.x + Math.cos(a) * radius, y: center.y + Math.sin(a) * radius };
    if (distance(p, u.position) <= arrivalRadius || occupied(frame, p) || !ground(frame, p)) continue;
    if (obstructed(u, p)) continue;
    if (nearby.some(t => distance(p, t.position) < t.radius)) {
      fallback ??= p;
      continue;
    }
    return advance(frame, path, u, p);
  }
  if (fallback) return advance(frame, path, u, fallback);
}

function approachingArc(frame: Snapshot, u: Unit, center: Point, radius: number) {
  const end = u.movement?.target;
  if (!end || occupied(frame, end) || Math.abs(distance(end, center) - radius) > arrivalRadius) return false;
  return (end.x - center.x) * (u.position.x - center.x) + (end.y - center.y) * (u.position.y - center.y) > 0;
}

export function orders(
  frame: Snapshot,
  path: PathManager,
  id: string,
  members: Unit[],
  home: Point,
  mission: Mission,
  goal: Point,
  building: Snapshot['buildings'][number] | undefined,
  enemies: readonly Enemy[],
  refusedStances: ReadonlySet<string>,
  weapons: Weapons,
  towers: Tower[],
) {
  const actions: Action[] = [];
  const rear = members.filter(u => u.kind === 'javelin');
  const gap = rear.length ? Math.min(...rear.map(u => distance(u.position, goal))) : 0;
  const visibleBuilding = building && frame.buildings.includes(building) ? building : undefined;
  const slots = { peacekeeper: 0, javelin: 0, attack_dog: 0 };
  for (const u of members) {
    const index = slots[u.kind]++;
    if (!u.available || u.kind === 'attack_dog') continue;
    const hit = mission === 'attack' && u.kind === 'peacekeeper' && weapons.underFire(u);
    if (hit) {
      const action = respond(frame, path, u, hit, enemies, towers, weapons, refusedStances);
      if (action && !unitActionReason(frame, action)) {
        actions.push(propose(frame, 'under-fire', action, { source: id + '/under-fire', priority: 94 }));
      }
      continue;
    }
    const radius = rush.firingDistance[u.kind],
      range = radius + 15;
    const native = frame.source === 'native' && frame.capabilities.directAttack && u.directAttack;
    const demo = frame.source !== 'native' && frame.capabilities.directAttack;
    const armor = enemies.some(e => e.targetKind === 'vehicle' && distance(e.position, u.position) <= range);
    const siege =
      !demo && u.kind === 'javelin' && visibleBuilding && !armor && distance(u.position, goal) <= rush.contactRadius;
    const target =
      mission === 'rally' || siege
        ? undefined
        : contact(
            frame,
            u,
            enemies.filter(e => {
              const d = distance(e.position, u.position);
              if (native && e.targetKind === 'vehicle') return d <= range;
              return (
                mission === 'defend' ||
                d <= (u.kind === 'peacekeeper' && e.targetKind === 'vehicle' ? range : rush.contactRadius)
              );
            }),
            range,
            weapons,
          );
    const center = target?.position ?? (building ? goal : undefined);
    const inRange = center && distance(u.position, center) <= range;
    const separated =
      !inRange &&
      !target &&
      mission === 'attack' &&
      u.kind === 'peacekeeper' &&
      gap - distance(u.position, goal) > rush.maxSeparation;
    const moving = !!underway(u);
    const onCourse = moving && center && approachingArc(frame, u, center, radius);
    const screen = towers.some(t => nearTower(u.position, t)) && !(siege && inRange);
    const stance = (target && inRange) || screen ? 'hold_ground' : 'aggressive';
    const shot = weapons.attack(frame, u, target ?? visibleBuilding);
    const mode = weapons.order(frame, u, !!(siege && inRange && (!moving || u.alternateMode || shot)));
    let action: Action | undefined;
    if (shot && mode) {
      action = mode;
    } else if (shot && (demo || !u.alternateMode || siege)) {
      action = shot;
    } else if (!separated && center && moving && !onCourse && distance(u.position, center) <= rush.contactRadius) {
      action = firingMove(frame, path, u, u.position, center, radius, index, towers);
    } else if (mode) {
      action = mode;
    } else if (
      mission !== 'rally' &&
      !demo &&
      u.stance &&
      u.stance !== stance &&
      !refusedStances.has(u.id + '/' + stance) &&
      !onCourse
    ) {
      action = { type: 'set_stance', unitId: u.id, stance };
    } else {
      if (inRange || (onCourse && !separated)) continue;
      if (mission === 'rally' && distance(u.position, home) <= rush.rallyRadius) continue;
      if (separated) {
        // Interrupt an outstanding long move once, then wait locally for the rear rank.
        if (u.movement?.state !== 'moving' || distance(u.position, u.movement.target) < 100) continue;
        const fraction = 70 / Math.max(70, distance(u.position, goal));
        action = advance(frame, path, u, {
          x: u.position.x + (goal.x - u.position.x) * fraction,
          y: u.position.y + (goal.y - u.position.y) * fraction,
        });
      } else if (center) {
        const origin = distance(u.position, center) > rush.contactRadius && building && !target ? home : u.position;
        action = firingMove(frame, path, u, origin, center, radius, index, towers);
      } else {
        const point = formation(home, goal, u, index);
        if (distance(u.position, point) < 55) continue;
        action = advance(frame, path, u, point);
      }
    }
    if (action && !unitActionReason(frame, action)) {
      const counter = native && u.kind === 'javelin' && target?.targetKind === 'vehicle' && action.type === 'attack';
      const priority = counter
        ? 91
        : action.type === 'set_mode'
          ? 85
          : mission === 'defend'
            ? 80
            : native && action.type === 'attack'
              ? 78
              : 60;
      actions.push(propose(frame, counter ? 'anti-armor' : id, action, { source: id + '/' + mission, priority }));
    }
  }
  return actions;
}
