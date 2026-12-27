import type { Snapshot } from '../feed';
import type { ConstructionKind, ConstructionView, ConstructionYard } from '../core/contracts';
import { BUILDERS, CONSTRUCTION_YARDS, STRUCTURES } from '../../../sdk/src/catalog';
import { productionReason } from '../../../sdk/src/technology';

export function openingKind(typeId: string): ConstructionKind | undefined {
  return STRUCTURES.get(typeId);
}

export function isConstructionYard(typeId: string): boolean {
  return CONSTRUCTION_YARDS.has(typeId);
}

export function readConstruction(snapshot: Snapshot): ConstructionView {
  const yards = new Map<string, ConstructionYard>();
  const owned: ConstructionView['owned'][number][] = [];
  const buildings = snapshot.buildings;
  for (const building of buildings ?? []) {
    const kind = openingKind(building.typeId);
    if (kind) owned.push({ kind, position: building.position });
    if (!building.instanceId || !BUILDERS.has(building.typeId) || !building.production) continue;
    const costs = new Map<ConstructionKind, number>();
    const enabled = new Set<ConstructionKind>();
    const disabledReasons = new Map<ConstructionKind, string>();
    for (const option of building.trainable ?? []) {
      const kind = openingKind(option.typeId);
      if (kind && option.structure) {
        if (enabled.has(kind)) continue;
        costs.set(kind, option.cost);
        const reason = productionReason(option);
        if (!reason) enabled.add(kind);
        else disabledReasons.set(kind, reason);
      }
    }
    if (!costs.size) continue;
    const queue = building.production.map(item => ({
      kind: openingKind(item.typeId) ?? null,
      ready: item.state === 'ready_to_place',
    }));
    const disabled = new Set([...costs.keys()].filter(kind => !enabled.has(kind)));
    for (const kind of enabled) disabledReasons.delete(kind);
    const clearance = building.nativeControl?.clearance;
    if (clearance === 'researching') queue.push({ kind: null, ready: false });
    yards.set(building.instanceId, {
      id: building.instanceId,
      position: building.position,
      costs,
      queue,
      disabled,
      disabledReasons,
      clearance,
    });
  }
  return { complete: !!buildings && (snapshot.buildingCount ?? buildings.length) === buildings.length, yards, owned };
}
