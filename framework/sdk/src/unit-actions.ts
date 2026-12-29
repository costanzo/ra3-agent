import type {
  Action,
  Actor,
  Aircraft,
  AttackOrder,
  Movement,
  MoveMode,
  MoveOrder,
  FormationOrder,
  GroupOrder,
  RouteOrder,
  RouteStep,
  Point,
  Snapshot,
  Stance,
  Unit,
  UnitContact,
  Vehicle,
  WeaponState,
} from './index';
import { terrainAt } from './terrain';
import { arrivalRadius, type PathStep } from './navigation';
import { nextStep } from './terrain-pathfinder';

import { abilityReason } from './capabilities';
import { deployCore, hasYard } from './deployment';
import { evacuate } from './evacuation';
import { gameObject } from './catalog';
import { attackProfile } from './weapons';
export { attackProfile };
export { arrivalRadius };

export function destinationReason(position: Point, target: Point, previous?: Movement, mode?: MoveMode) {
  if (Math.hypot(position.x - target.x, position.y - target.y) <= arrivalRadius) return 'already_arrived';
  if (
    !previous ||
    previous.mode !== mode ||
    Math.hypot(previous.target.x - target.x, previous.target.y - target.y) > arrivalRadius
  )
    return;
  if (previous.state === 'submitted' || previous.state === 'moving') return 'already_moving';
  if (previous.state === 'failed') return 'movement_failed';
}

/** Absolute world destination. Terrain height is resolved by the host. */
export function moveTo(unit: Pick<Unit, 'id'> | string, { x, y }: Point, mode?: MoveMode) {
  return {
    type: 'move',
    unitId: typeof unit === 'string' ? unit : unit.id,
    target: { x, y },
    ...(mode !== undefined && { mode }),
  } as const;
}

export const moveModes: readonly MoveMode[] = ['attack', 'assault', 'force', 'reverse'];

/** Reserve one slot for the return to the starting position on a patrol. */
export function validRoute(leader: string, order: RouteOrder) {
  const { mode, steps } = order;
  return (
    ['waypoints', 'plan', 'patrol'].includes(mode) &&
    Array.isArray(steps) &&
    steps.length >= 1 &&
    steps.length <= 31 &&
    steps[0]?.unitId === leader &&
    Array.from(steps).every(step => {
      if (!step || typeof step.unitId !== 'string' || !step.unitId || (mode !== 'plan' && step.unitId !== leader))
        return false;
      if (step.type === 'move')
        return (
          !('direction' in step) &&
          (step.mode === undefined || moveModes.includes(step.mode)) &&
          !!step.target &&
          [step.target.x, step.target.y].every(v => Number.isFinite(v) && v >= 0 && v <= 65536)
        );
      return (
        mode !== 'patrol' &&
        step.type === 'attack' &&
        !('mode' in step) &&
        !('direction' in step) &&
        typeof step.targetId === 'string' &&
        !!step.targetId &&
        step.targetId !== step.unitId &&
        ['unit', 'building'].includes(step.targetType) &&
        Number.isSafeInteger(step.playerId) &&
        step.playerId >= 0 &&
        step.playerId <= 0xffffffff
      );
    })
  );
}

export function routeActors(order: RouteOrder | FormationOrder | GroupOrder): string[] {
  return order.type === 'route' ? [...new Set(order.steps.map(step => step.unitId))] : order.members;
}

export function routeSteps(steps: readonly RouteStep[]): RouteStep[] {
  return steps.map(step => {
    const { unitId, type } = step;
    if (type === 'move') {
      const { x, y } = step.target;
      return { unitId, type, target: { x, y }, ...(step.mode && { mode: step.mode }) };
    }
    const { playerId, targetId, targetType } = step;
    return { unitId, type, playerId, targetId, targetType };
  });
}

/** Draft a coordinated group of move and attack orders. Nothing is sent until returned by the Bot. */
export function plan(steps: readonly RouteStep[], mode: RouteOrder['mode'] = 'plan'): RouteOrder & { unitId: string } {
  const unitId = steps[0]?.unitId;
  const order = { type: 'route' as const, mode, unitId, steps: [...steps] };
  if (!validRoute(unitId, order)) throw new RangeError('Invalid route or actors');
  return { ...order, steps: routeSteps(steps) };
}
export function waypoints(unitId: string, steps: readonly (MoveOrder | AttackOrder)[]) {
  return plan(
    steps.map(step => ({ ...step, unitId })),
    'waypoints',
  );
}
export function patrol(unitId: string, points: readonly Point[], mode?: MoveMode) {
  return plan(
    points.map(target => moveTo(unitId, target, mode)),
    'patrol',
  );
}

type DestinationMap = Partial<Pick<Snapshot, 'terrain' | 'source' | 'observedUnits'>>;

function validMembers(leader: string, members: string[]) {
  return (
    typeof leader === 'string' &&
    !!leader.trim() &&
    Array.isArray(members) &&
    members.length >= 1 &&
    members.length <= 31 &&
    Array.from(members).every(id => typeof id === 'string' && !!id.trim() && id !== leader) &&
    new Set(members).size === members.length
  );
}

/** The inner command is a closed set. Never accept a second sender or a nested group. */
export function validGroup(leader: string, action: GroupOrder): boolean {
  if (!action || action.type !== 'group' || !validMembers(leader, action.members)) return false;
  const { members, order } = action;
  if (!order || typeof order !== 'object' || Array.isArray(order)) return false;
  const only = (...keys: string[]) => Object.keys(order).every(key => key === 'type' || keys.includes(key));
  switch (order.type) {
    case 'move':
      return (
        only('target', 'mode') &&
        (order.mode === undefined || order.mode === 'attack') &&
        !!order.target &&
        [order.target.x, order.target.y].every(v => Number.isFinite(v) && v >= 0 && v <= 65536)
      );
    case 'attack':
      return (
        only('targetType', 'targetId', 'playerId') &&
        typeof order.targetId === 'string' &&
        !!order.targetId.trim() &&
        order.targetId !== leader &&
        !members.includes(order.targetId) &&
        ['unit', 'building'].includes(order.targetType) &&
        Number.isSafeInteger(order.playerId) &&
        order.playerId >= 0 &&
        order.playerId <= 0xffffffff
      );
    case 'stop':
    case 'scatter':
      return only();
    case 'set_stance':
      return only('stance') && stances.includes(order.stance);
    default:
      return false;
  }
}

export function validFormation(leader: string, order: FormationOrder, map?: DestinationMap) {
  const { members, columns, angle, target } = order;
  const valid =
    validMembers(leader, members) &&
    Number.isSafeInteger(columns) &&
    columns >= 1 &&
    columns <= members.length + 1 &&
    Number.isFinite(angle) &&
    Math.abs(angle) <= Math.PI &&
    !!target &&
    [target.x, target.y].every(v => Number.isFinite(v) && v >= 0 && v <= 65536);
  if (!valid || !map) return valid;
  // Native formations are projected by the game. Demo applies each slot directly.
  if (map.source !== 'demo') return validDestination(map, target);
  return formationSlots(order).every((point, i) => validDestination(map, point, i === 0 ? leader : members[i - 1]));
}

export function formationSlots(order: FormationOrder) {
  const { members, target, columns, angle } = order;
  const sin = Math.sin(angle),
    cos = Math.cos(angle);
  return Array.from({ length: members.length + 1 }, (_, i) => {
    const row = Math.floor(i / columns);
    const offset = (i % columns) - (Math.min(columns, members.length + 1 - row * columns) - 1) / 2;
    return { x: target.x - 60 * (row * cos + offset * sin), y: target.y + 60 * (offset * cos - row * sin) };
  });
}

export function validDestination(map: DestinationMap, point: Point, unitId?: string) {
  const { z, surface } = terrainAt(map, point);
  if (z === undefined) return false;
  // Native pathing depends on the unit's movement domain. Only demo ground orders require dry land.
  if (map.source !== 'demo' || surface === 'land') return true;
  return (
    !!unitId &&
    !!map.observedUnits?.some(u => u.ownership === 'local' && u.controlId === unitId && u.targetKind === 'aircraft')
  );
}

export function movementFor(
  frame: Snapshot,
  unit: Unit,
  target: Point,
  route?: (unit: Unit, target: Point, frame: Snapshot) => PathStep | undefined,
) {
  if (!frame.capabilities.moveTo) return;
  const step = route?.(unit, target, frame);
  if (step && step.state !== 'move') return;
  if (!step && frame.source === 'demo' && nextStep(unit.position, target, frame.terrain).state === 'unreachable')
    return;
  const action = moveTo(unit, step?.target ?? target);
  if (!unitActionReason(frame, action)) return action;
}

export const stances: readonly Stance[] = ['guard', 'aggressive', 'hold_ground', 'hold_fire'];
export type UnitAction = Extract<Action, { unitId: string }>;
export const demoRange = { peacekeeper: 160, javelin: 225, attack_dog: 90 } as const;

function alive(target: Pick<Unit, 'health'>) {
  const hp = target.health?.current ?? 0;
  return Number.isFinite(hp) && hp > 0;
}

type Attacker = WeaponState &
  Pick<Unit, 'position' | 'directAttack'> &
  Pick<Unit, 'alternateMode'> &
  (Pick<Unit | Aircraft | Vehicle, 'kind'> | Pick<Actor, 'typeId'>);
type AttackTarget = Pick<UnitContact, 'targetKind' | 'airborne' | 'typeId'>;

function flying(enemy?: AttackTarget) {
  return enemy?.targetKind === 'aircraft' || enemy?.airborne === true || enemy?.typeId === '0x12E7D7A4';
}

export function attackReason(unit: Attacker, enemy?: Snapshot['enemies'][number]) {
  if (!enemy || enemy.targetable === false || !alive(enemy)) return 'target_unavailable';
  const airborne = flying(enemy);
  const def = gameObject('typeId' in unit ? unit.typeId : unit.kind);
  const attack = def?.attack;
  if (attack?.airOnly && !airborne) return 'target_incompatible';
  if (enemy.targetKind === 'aircraft' && !attack?.airOnly) return 'target_incompatible';
  if (unit.directAttack && airborne && attack?.air === null) return 'target_incompatible';
  if (def?.kind === 'attack_dog' && enemy.targetKind !== 'infantry') return 'target_incompatible';
  const profile = unit.directAttack ? attackProfile(unit, enemy) : undefined;
  const range = unit.directAttack
    ? profile?.orderRange
    : 'kind' in unit && (unit.kind === 'peacekeeper' || unit.kind === 'javelin' || unit.kind === 'attack_dog')
      ? demoRange[unit.kind]
      : undefined;
  if (!range) return 'direct_attack_unsupported';
  const distance = Math.hypot(unit.position.x - enemy.position.x, unit.position.y - enemy.position.y);
  if (!Number.isFinite(distance) || distance < (profile?.minimumOrderRange ?? 0) || distance > range)
    return 'target_out_of_range';
}

export function observedTarget(snapshot: Pick<Snapshot, 'enemies'>, playerId: number, targetId: string) {
  return snapshot.enemies.find(enemy => enemy.playerId === playerId && enemy.id === targetId && alive(enemy));
}

function nativeId(id: string) {
  return /^[1-9]\d{0,9}$/.test(id) && Number(id) < 0xffffffff;
}

/** Shared validation for the strategy snapshot, host recheck and Bridge submission. */
export function attackOrderReason(
  snapshot: Pick<Snapshot, 'source' | 'roster' | 'capabilities' | 'enemies' | 'buildings'>,
  unit: (Attacker & Pick<Unit, 'id' | 'health'>) | undefined,
  order: AttackOrder,
) {
  const { playerId, targetId, targetType } = order;
  const native = snapshot.source === 'native';
  if (
    !snapshot.capabilities.directAttack ||
    (targetType === 'building' && (!native || !snapshot.capabilities.directBuildingAttack))
  ) {
    return 'direct_attack_unsupported';
  }
  if (!snapshot.capabilities.canControl || !unit || (unit.health?.current ?? 1) <= 0) return 'unit_unavailable';
  if (!native && (!('kind' in unit) || !(unit.kind in demoRange))) return 'direct_attack_unsupported';
  if (native) {
    if (!unit.directAttack) return 'direct_attack_unsupported';
    if (!nativeId(unit.id) || !alive(unit)) return 'unit_unavailable';
    if (
      !nativeId(targetId) ||
      targetId === unit.id ||
      !Number.isSafeInteger(playerId) ||
      playerId < 0 ||
      playerId > 0xffffffff ||
      snapshot.roster?.self.id === playerId ||
      snapshot.roster?.allies?.some(p => p.id === playerId)
    )
      return 'target_unavailable';
  }
  if (targetType === 'building') {
    const site = snapshot.buildings.find(b => b.ownership === 'enemy' && b.id === targetId && b.playerId === playerId);
    return attackReason(unit, site);
  }
  const target = observedTarget(snapshot, playerId, targetId);
  if (
    targetType !== 'unit' ||
    (native &&
      target?.targetKind !== 'infantry' &&
      target?.targetKind !== 'vehicle' &&
      target?.targetKind !== 'aircraft')
  ) {
    return 'target_unavailable';
  }
  return attackReason(unit, target);
}

/** The host repeats these checks using the latest frame. */
export function unitActionReason(snapshot: Snapshot, action: UnitAction): string | undefined {
  if (action.type === 'group') {
    if (!validGroup(action.unitId, action)) return 'invalid_group';
    // A group can include members already at the destination or in the requested stance.
    let needed = false;
    let unchanged: string | undefined;
    for (const unitId of [action.unitId, ...action.members]) {
      const reason = unitActionReason(snapshot, { ...action.order, unitId });
      if (!reason) needed = true;
      else if (reason === 'already_arrived' || reason === 'already_moving' || reason === 'stance_already_set')
        unchanged = reason;
      else return reason;
    }
    return needed ? undefined : unchanged;
  }
  if (action.type === 'route') {
    if (!validRoute(action.unitId, action)) return 'invalid_route';
    for (const step of action.steps) {
      const reason = unitActionReason(snapshot, step);
      if (reason && !['already_arrived', 'already_moving', 'movement_failed'].includes(reason)) return reason;
    }
    return;
  }
  if (action.type === 'evacuate') return evacuate(snapshot, action.unitId) ? undefined : 'evacuation_unavailable';
  if (action.type === 'deploy_core') return deployCore(snapshot, action.unitId) ? undefined : 'deployment_unavailable';
  if (action.type === 'deploy') {
    if (snapshot.source !== 'native' || !snapshot.deployment?.some(mcv => mcv.id === action.unitId))
      return 'deployment_unavailable';
    if (
      snapshot.manualUnits?.includes(action.unitId) ||
      !snapshot.deployment.some(mcv => mcv.id === action.unitId && mcv.available)
    )
      return 'unit_unavailable';
    if (!snapshot.constructionComplete) return 'incomplete_roster';
    if (hasYard(snapshot.buildings, snapshot.yards)) return 'yard_exists';
    return;
  }
  const actor = snapshot.actors?.find(a => a.id === action.unitId);
  if (action.type === 'use_ability') {
    if (
      snapshot.source !== 'native' ||
      !snapshot.capabilities.canControl ||
      !actor?.available ||
      snapshot.manualUnits?.includes(actor.id)
    )
      return 'unit_unavailable';
    return abilityReason(actor, action, snapshot.enemies, snapshot.roster, snapshot.observedUnits);
  }
  const plane = snapshot.aircraft?.find(item => item.id === action.unitId);
  if (action.type === 'return_to_base') {
    if (snapshot.source !== 'native' || !plane?.canReturn) return 'return_unavailable';
    if (
      !snapshot.capabilities.canControl ||
      !plane.available ||
      !alive(plane) ||
      snapshot.manualUnits?.includes(plane.id)
    )
      return 'unit_unavailable';
    return;
  }
  const vehicle = snapshot.vehicles?.find(item => item.id === action.unitId);
  if (vehicle && snapshot.source !== 'native') return 'unit_unavailable';
  const known = snapshot.units.find(item => item.id === action.unitId) ?? vehicle;
  const unit = known ?? actor;
  if (action.type === 'attack') {
    const attacker = known ?? plane ?? actor;
    return attackOrderReason(
      snapshot,
      attacker?.available && !snapshot.manualUnits?.includes(attacker.id) ? attacker : undefined,
      action,
    );
  }
  if (
    !snapshot.capabilities.canControl ||
    !unit?.available ||
    snapshot.manualUnits?.includes(action.unitId) ||
    (unit.health?.current ?? 1) <= 0
  )
    return 'unit_unavailable';
  if (action.type === 'set_mode') {
    if (snapshot.source !== 'native' || typeof unit.alternateMode !== 'boolean') return 'mode_unavailable';
    if (unit.alternateMode === action.alternate) return 'mode_already_set';
  }
  if (action.type === 'formation') {
    if (!snapshot.capabilities.moveTo || !validFormation(action.unitId, action, snapshot)) return 'invalid_formation';
    for (const unitId of action.members) {
      if (unitActionReason(snapshot, { type: 'stop', unitId })) return 'unit_unavailable';
    }
  }
  if (action.type === 'move') {
    if (!snapshot.capabilities.moveTo) return 'move_to_unsupported';
    if (!validDestination(snapshot, action.target, action.unitId)) return 'invalid_point';
    if (action.mode !== undefined && !moveModes.includes(action.mode)) return 'invalid_move_mode';
    if (action.mode === 'reverse') {
      const observed = snapshot.observedUnits.find(row => row.ownership === 'local' && row.controlId === action.unitId);
      if (
        snapshot.units.some(u => u.id === action.unitId) ||
        plane ||
        observed?.targetKind === 'infantry' ||
        observed?.targetKind === 'aircraft' ||
        observed?.airborne
      )
        return 'reverse_unavailable';
    }
    return destinationReason(unit.position, action.target, unit.movement, action.mode);
  }
  if (action.type === 'set_stance') {
    if (!unit.stance) return 'stance_unavailable';
    if (unit.stance === action.stance) return 'stance_already_set';
  }
}
