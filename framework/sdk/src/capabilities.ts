import type { AbilityOrder, Actor, BuildingControl, MaintenanceOrder, Snapshot } from './index';
import { gameObject } from './catalog';

const validId = (id: string) => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id) && Number(id) < 0xffffffff;

export function validAbility(order: AbilityOrder) {
  const { target, abilityId } = order;
  if (typeof abilityId !== 'string' || !abilityId || !target) return false;
  switch (target.type) {
    case 'none':
      return true;
    case 'position':
      return [target.x, target.y, target.z].every(n => Number.isFinite(n) && Math.abs(n) <= 65536);
    case 'unit':
      return (
        validId(target.targetId) &&
        Number.isInteger(target.playerId) &&
        target.playerId >= 0 &&
        target.playerId <= 0xffffffff
      );
    default:
      return false;
  }
}

/** Only expose powers present both in the catalog and on this specific actor. */
export function abilityReason(
  actor: Omit<Actor, 'available'> | undefined,
  order: AbilityOrder,
  enemies: Snapshot['enemies'],
  roster: Snapshot['roster'],
  observations?: Snapshot['observedUnits'],
) {
  if (!actor || !validId(actor.id) || !Number.isFinite(actor.health?.current) || !(actor.health.current > 0))
    return 'unit_unavailable';
  if (!validAbility(order)) return 'invalid_ability';
  const { target, abilityId } = order;
  const def = gameObject(actor.typeId);
  const skill = actor.abilities.find(a => a.id === abilityId);
  if (!skill || !def?.abilities?.some(a => a.id === abilityId && a.target === skill.target))
    return 'ability_unavailable';
  // Direct unload would bypass passenger and container takeovers, even on incomplete snapshots.
  if (abilityId === 'unload') return 'use_evacuate';
  // Dedicated actions bind the position and verify the resulting building.
  if (abilityId === 'deploy' && actor.deploying) return 'deployment_unavailable';
  if (abilityId === 'deploy' && target.type === 'position' && (target.x < 0 || target.y < 0)) return 'invalid_point';
  if (abilityId === 'deploy' && def.deploysInto) return 'use_deploy_core';
  if (abilityId === 'deploy' && def.deploysYard) return 'use_deploy';
  if (target.type !== 'unit') return target.type === skill.target ? undefined : 'target_incompatible';
  if (target.targetId === actor.id) return 'target_unavailable';
  const friendly =
    roster?.self.id === target.playerId
      ? 'local'
      : roster?.allies?.some(a => a.id === target.playerId)
        ? 'ally'
        : undefined;
  if (friendly) {
    if (abilityId !== 'disguise' || skill.target !== 'infantry') return 'target_unavailable';
    const unit = observations?.find(
      u => u.ownership === friendly && u.playerId === target.playerId && u.id === target.targetId,
    );
    if (
      !unit?.targetable ||
      unit.contained ||
      !Number.isFinite(unit.health?.current) ||
      (unit.health?.current ?? 0) <= 0
    )
      return 'target_unavailable';
    return unit.targetKind === 'infantry' ? undefined : 'target_incompatible';
  }
  const enemy = enemies.find(e => e.id === target.targetId && e.playerId === target.playerId);
  if (
    !enemy ||
    enemy.targetable === false ||
    !Number.isFinite(enemy.health?.current) ||
    (enemy.health?.current ?? 0) <= 0
  )
    return 'target_unavailable';
  if (skill.target === 'enemy_vehicle' && enemy.targetKind === 'vehicle') return;
  if (skill.target === 'infantry' && enemy.targetKind === 'infantry') return;
  return 'target_incompatible';
}

export function maintenanceReason(building: Omit<BuildingControl, 'available'> | undefined, action: MaintenanceOrder) {
  if (!building || !validId(building.id)) return 'building_unavailable';
  if (action.type === 'sell') return building.canSell ? undefined : 'sale_unavailable';
  if (typeof building.repairing !== 'boolean' || typeof action.enabled !== 'boolean') return 'repair_unavailable';
  if (action.enabled === building.repairing) return 'repair_already_set';
}
