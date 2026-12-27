import { gameObject } from '../../../sdk/src/catalog';
import { corePlacement, hasYard, nativeId } from '../../../sdk/src/deployment';
import type { TaskUnitIntent, WorldView } from './contracts';
import { validWorldPoint } from './placement';

type Deployment = Extract<TaskUnitIntent['action'], { type: 'deploy_core' | 'deploy' }>;

export function currentDeployment(world: WorldView, unitId: string, type: Deployment['type']): Deployment | undefined {
  if (world.source !== 'native' || !world.construction?.complete || !world.buildings) return;
  if (type === 'deploy_core') {
    if (!world.observedUnits) return;
    return corePlacement(
      {
        source: world.source,
        terrain: world.terrain,
        roster: world.roster,
        constructionComplete: true,
        buildings: world.buildings,
        observedUnits: world.observedUnits,
      },
      world.actors?.get(unitId),
    );
  }
  const position = world.deployment?.get(unitId);
  if (
    position &&
    position.x >= 0 &&
    position.y >= 0 &&
    validWorldPoint(position) &&
    !hasYard(world.buildings, world.construction.yards.values())
  )
    return { type, position };
}

export function sameDeployment(world: WorldView, unitId: string, action: Deployment) {
  const current = currentDeployment(world, unitId, action.type);
  if (
    !current ||
    current.position.x !== action.position.x ||
    current.position.y !== action.position.y ||
    current.position.z !== action.position.z
  )
    return false;
  return (
    action.type === 'deploy' ||
    (current.type === 'deploy_core' &&
      current.typeId === action.typeId &&
      current.buildingTypeId === action.buildingTypeId &&
      current.playerId === action.playerId)
  );
}

/** A replaced unit and a newly observed structure are evidence of unpacking, not construction completion. */
export function deploymentObserver(world: WorldView, unitId: string, action: Deployment) {
  const playerId = world.roster?.self.id;
  const faction = gameObject(world.actors?.get(unitId)?.typeId)?.faction;
  const previous = new Set(world.buildings?.map(b => b.id));
  const { x, y } = action.position;
  return (next: WorldView) => {
    if (
      next.source !== 'native' ||
      !next.construction?.complete ||
      next.roster?.self.id !== playerId ||
      (!next.roster?.self.unitsComplete && !next.roster?.self.unitIdentities) ||
      next.roster?.self.unitIdentities?.some(u => u.id === unitId) ||
      !next.observedUnits ||
      next.observedUnits.some(u => u.ownership === 'local' && (u.id === unitId || u.controlId === unitId))
    )
      return false;
    if (
      action.type === 'deploy_core' &&
      (!next.roster?.self.buildingsComplete || next.observedUnits.some(u => u.ownership === 'local' && !nativeId(u.id)))
    )
      return false;
    return (
      next.buildings?.some(b => {
        if (
          b.ownership !== 'local' ||
          b.playerId !== playerId ||
          !b.id ||
          previous.has(b.id) ||
          !b.health ||
          !Number.isFinite(b.health.current) ||
          b.health.current <= 0 ||
          !(Math.hypot(b.position.x - x, b.position.y - y) <= 100)
        )
          return false;
        const def = gameObject(b.typeId);
        return action.type === 'deploy_core'
          ? nativeId(b.id) && def?.id === action.buildingTypeId
          : b.constructionYard && def?.faction === faction;
      }) === true
    );
  };
}
