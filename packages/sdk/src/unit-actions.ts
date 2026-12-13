import type { Action, Snapshot, Stance, Unit } from './index';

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
  if (action.type === 'attack') return attackReason(unit, observedTarget(snapshot, action.playerId, action.targetId));
  if (action.type === 'set_stance' || action.type === 'hold_ground') {
    if (!unit.stance) return 'stance_unavailable';
    if (unit.stance === (action.type === 'hold_ground' ? 'hold_ground' : action.stance)) return 'stance_already_set';
  }
}
