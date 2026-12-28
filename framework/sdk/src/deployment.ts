import type { Actor, Snapshot } from './index';
import { gameCatalog, gameObject, isTrainableKind } from './catalog';
import { terrainAt } from './terrain';

/** Look up the mobile product, including when the building is a map or terrain variant. */
export function coreFor(buildingType: string) {
  const building = gameObject(buildingType);
  if (building?.category !== 'building') return;
  const core = gameCatalog.objects.find(o => o.deploysInto === building.id);
  if (core && isTrainableKind(core.kind)) return { ...core, kind: core.kind, deploysInto: building.id } as const;
}

export function hasYard(buildings: Snapshot['buildings'], builders: Iterable<{ readonly id: string }>) {
  if (buildings.some(b => b.ownership === 'local' && b.constructionYard)) return true;
  // Construction queues can also belong to Soviet cranes. Unidentified builders cannot rule out a yard.
  for (const builder of builders) {
    const definition = gameObject(buildings.find(b => b.ownership === 'local' && b.id === builder.id)?.typeId);
    if (!definition || definition.yard) return true;
  }
  return false;
}

export const nativeId = (id?: string) => !!id && /^[1-9]\d{0,9}$/.test(id) && Number(id) < 0xffffffff;

type DeploymentView = Pick<
  Snapshot,
  'source' | 'roster' | 'buildings' | 'observedUnits' | 'constructionComplete' | 'terrain'
>;

/** Bind an observed local mobile core to its own position and the single replacement from the catalog. */
export function corePlacement(view: DeploymentView, actor?: Omit<Actor, 'available'>) {
  const player = view.roster?.self;
  if (
    view.source !== 'native' ||
    !view.constructionComplete ||
    !player?.buildingsComplete ||
    (!player.unitsComplete && !player.unitIdentities?.some(u => u.id === actor?.id && u.typeId === actor?.typeId)) ||
    !actor ||
    !nativeId(actor.id) ||
    actor.deploying ||
    !Number.isFinite(actor.health?.current) ||
    actor.health.current <= 0 ||
    !actor.abilities.some(a => a.id === 'deploy' && a.target === 'position')
  )
    return;
  const { typeId, position } = actor;
  const buildingTypeId = gameObject(typeId)?.deploysInto;
  const building = gameObject(buildingTypeId);
  if (
    !buildingTypeId ||
    building?.category !== 'building' ||
    position.x < 0 ||
    position.y < 0 ||
    ![position.x, position.y, position.z].every(n => Number.isFinite(n) && Math.abs(n) <= 65536)
  )
    return;
  if (view.observedUnits.some(u => u.ownership === 'local' && !nativeId(u.id))) return;
  const matches = view.observedUnits.filter(
    u => u.ownership === 'local' && (u.id === actor.id || u.controlId === actor.id),
  );
  if (
    matches.length !== 1 ||
    matches[0].id !== actor.id ||
    matches[0].controlId !== actor.id ||
    matches[0].deploying ||
    matches[0].contained ||
    matches[0].playerId !== player.id ||
    matches[0].typeId !== typeId
  )
    return;
  if (
    view.buildings.some(b => b.ownership === 'local' && gameObject(b.typeId)?.id === buildingTypeId && !nativeId(b.id))
  )
    return;
  if (view.terrain) {
    const tile = terrainAt(view, position);
    if (tile.z === undefined || (building.water && tile.surface === 'land')) return;
  }
  return { type: 'deploy_core', typeId, buildingTypeId, position, playerId: player.id } as const;
}

export function deployCore(snapshot: Snapshot, unitId: string) {
  if (!snapshot.capabilities.canControl || snapshot.manualUnits?.includes(unitId)) return;
  const actor = snapshot.actors?.find(a => a.id === unitId);
  if (actor?.available && corePlacement(snapshot, actor)) return { type: 'deploy_core', unitId } as const;
}
