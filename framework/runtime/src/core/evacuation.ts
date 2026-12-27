import type { EvacuationGroup, WorldView } from './contracts';

/** An unload order is addressed to one passenger but affects the entire container. */
export function evacuationIds(group: EvacuationGroup) {
  return [group.containerId, ...group.passengers.map(p => p.id)];
}

export function sameEvacuation(world: WorldView, unitId: string, expected: EvacuationGroup) {
  if (world.source !== 'native') return;
  const group = world.evacuations?.find(item => item.containerId === expected.containerId);
  if (
    !group ||
    group.containment !== expected.containment ||
    !group.passengers.some(p => p.id === unitId) ||
    group.passengers.length !== expected.passengers.length ||
    !group.passengers.every(p => expected.passengers.some(before => before.id === p.id && before.typeId === p.typeId))
  )
    return;
  return group;
}
