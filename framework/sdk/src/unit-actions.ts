import type {
  Action,
  Actor,
  Aircraft,
  AttackOrder,
  Movement,
  Point,
  Snapshot,
  Stance,
  Unit,
  UnitContact,
  Vehicle,
  WeaponState,
} from './index';
import { elevationAt, worldToCell } from './terrain';
import { nextStep, type PathStep } from './navigation';

import { abilityReason } from './capabilities';
import { deployCore, hasYard } from './deployment';
import { evacuate } from './evacuation';
import { ranges } from './generated/catalog';
import { gameObject } from './catalog';
import { attackProfile } from './weapons';
export { attackProfile };
export const arrivalRadius = 30;

export function destinationReason(position: Point, target: Point, previous?: Movement) {
  if (Math.hypot(position.x - target.x, position.y - target.y) <= arrivalRadius) return 'already_arrived';
  if (!previous || Math.hypot(previous.target.x - target.x, previous.target.y - target.y) > arrivalRadius) return;
  if (previous.state === 'submitted' || previous.state === 'moving') return 'already_moving';
  if (previous.state === 'failed') return 'movement_failed';
}

/** Absolute world destination. Terrain height is resolved by the host. */
export function moveTo(unit: Pick<Unit, 'id'> | string, { x, y }: Point) {
  return { type: 'move', unitId: typeof unit === 'string' ? unit : unit.id, target: { x, y } } as const;
}

export function validDestination(map: Pick<Snapshot, 'terrain' | 'navigationGrid'>, point: Point) {
  const { terrain, navigationGrid: grid } = map;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return false;
  if (terrain && elevationAt(terrain, point) === undefined) return false;
  if (!grid) return !!terrain;
  const cell = worldToCell(grid, point);
  return !!cell && grid.rows[cell.y][cell.x] === '.';
}

export function movementFor(
  frame: Snapshot,
  unit: Unit,
  target: Point,
  route?: (unit: Unit, target: Point, frame: Snapshot) => PathStep | undefined,
): UnitAction | undefined {
  const override = route?.(unit, target, frame);
  if (!override && frame.capabilities.moveTo) {
    const action = moveTo(unit, target);
    if (!unitActionReason(frame, action)) return action;
    return;
  }
  const step = override ?? nextStep(unit.position, target, frame.navigationGrid);
  if (step.state === 'move') return { type: 'move', unitId: unit.id, direction: step.direction };
}

export const stances: readonly Stance[] = ['guard', 'aggressive', 'hold_ground', 'hold_fire'];
export type UnitAction = Extract<Action, { unitId: string }>;
export const demoRange = { peacekeeper: 160, javelin: 225, attack_dog: 90 } as const;
/** Legacy, unpromoted primary order limits. Use attackProfile for the current weapon. */
export const nativeAttackRange = Object.freeze(ranges);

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
  const { playerId, targetId, targetType = 'unit' } = order;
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
  const unit = known ?? (snapshot.source === 'native' ? actor : undefined);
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
  if (action.type === 'move' && action.target) {
    if (!snapshot.capabilities.moveTo) return 'move_to_unsupported';
    if (!validDestination(snapshot, action.target)) return 'invalid_point';
    return destinationReason(unit.position, action.target, unit.movement);
  }
  if (action.type === 'set_stance' || action.type === 'hold_ground') {
    if (!unit.stance) return 'stance_unavailable';
    if (unit.stance === (action.type === 'hold_ground' ? 'hold_ground' : action.stance)) return 'stance_already_set';
  }
}
