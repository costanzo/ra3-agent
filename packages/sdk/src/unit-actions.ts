import type { Action, Movement, Point, Snapshot, Stance, Unit } from './index';
import { elevationAt, worldToCell } from './terrain';
import { nextStep, type PathStep } from './navigation';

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

export function movementFor(frame: Snapshot, unit: Unit, target: Point,
  route?: (unit: Unit, target: Point, frame: Snapshot) => PathStep | undefined): UnitAction | undefined {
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

export function attackReason(unit: Pick<Unit, 'position' | 'kind'>, enemy?: Snapshot['enemies'][number]) {
  if (!enemy || (enemy.health?.current ?? 0) <= 0) return 'target_unavailable';
  if (unit.kind === 'attack_dog' && enemy.targetKind !== 'infantry') return 'target_incompatible';
  if (Math.hypot(unit.position.x - enemy.position.x, unit.position.y - enemy.position.y) > demoRange[unit.kind]) {
    return 'target_out_of_range';
  }
}

export function observedTarget(snapshot: Pick<Snapshot, 'enemies'>, playerId: number, targetId: string) {
  return snapshot.enemies.find(enemy => enemy.playerId === playerId && enemy.id === targetId
    && (enemy.health?.current ?? 0) > 0);
}

/** The host repeats these checks using the latest frame. */
export function unitActionReason(snapshot: Snapshot, action: UnitAction): string | undefined {
  if (action.type === 'deploy') {
    if (snapshot.source !== 'native' || !snapshot.deployment?.some(mcv => mcv.id === action.unitId)) return 'deployment_unavailable';
    if (!snapshot.deployment.some(mcv => mcv.id === action.unitId && mcv.available)) return 'unit_unavailable';
    if (!snapshot.constructionComplete) return 'incomplete_roster';
    if (snapshot.yards.length || snapshot.buildings.some(building => building.ownership === 'local' && building.constructionYard)) return 'yard_exists';
    return;
  }
  if (action.type === 'attack' && !snapshot.capabilities.directAttack) return 'direct_attack_unsupported';
  const unit = snapshot.units.find(item => item.id === action.unitId);
  if (!snapshot.capabilities.canControl || !unit?.available || (unit.health?.current ?? 1) <= 0) return 'unit_unavailable';
  if (action.type === 'set_mode') {
    if (snapshot.source !== 'native' || typeof unit.alternateMode !== 'boolean') return 'mode_unavailable';
    if (unit.alternateMode === action.alternate) return 'mode_already_set';
  }
  if (action.type === 'move' && action.target) {
    if (!snapshot.capabilities.moveTo) return 'move_to_unsupported';
    if (!validDestination(snapshot, action.target)) return 'invalid_point';
    return destinationReason(unit.position, action.target, unit.movement);
  }
  if (action.type === 'attack') return attackReason(unit, observedTarget(snapshot, action.playerId, action.targetId));
  if (action.type === 'set_stance' || action.type === 'hold_ground') {
    if (!unit.stance) return 'stance_unavailable';
    if (unit.stance === (action.type === 'hold_ground' ? 'hold_ground' : action.stance)) return 'stance_already_set';
  }
}
