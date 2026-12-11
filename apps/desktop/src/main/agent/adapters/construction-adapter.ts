import type { Snapshot } from '../../../feed';
import type { ConstructionKind, ConstructionView, ConstructionYard } from '../core/contracts';

const ALLIED_YARDS = new Set(['0x61A093F6', '0x3C2F364B', '0xECFE8555']);
const CONSTRUCTION_YARDS = new Set([
  ...ALLIED_YARDS, 'AlliedConstructionYard', 'SovietConstructionYard', 'JapanConstructionYard',
  '0xC16FF13F', '0x95D63EC0', '0x8B74D99F', '0x356FA3A9', '0x4580C4BD',
]);
const STRUCTURES = new Map<string, ConstructionKind>([
  ['0x89B86E3D', 'power_plant'], ['0x15FB0A56', 'power_plant'], ['0x261BE7D9', 'power_plant'],
  ['0x509BD329', 'barracks'], ['0x9841C73C', 'barracks'], ['0xD2F9ED39', 'barracks'],
  ['0x8ECE261C', 'refinery'], ['0xB8C56CA3', 'refinery'], ['0xD28A8AB1', 'refinery'], ['0x301A7EAE', 'refinery'],
]);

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
    if (!building.instanceId || !ALLIED_YARDS.has(building.typeId) || !building.production) continue;
    const costs = new Map<ConstructionKind, number>();
    const enabled = new Set<ConstructionKind>();
    for (const option of building.trainable ?? []) {
      const kind = openingKind(option.typeId);
      if (kind && option.structure) {
        costs.set(kind, option.cost);
        if (!option.disabledReason) enabled.add(kind);
      }
    }
    if (!costs.size) continue;
    const queue = building.production.map(item => ({
      kind: openingKind(item.typeId) ?? null,
      ready: item.state === 'ready_to_place',
    }));
    const disabled = new Set([...costs.keys()].filter(kind => !enabled.has(kind)));
    yards.set(building.instanceId, { id: building.instanceId, position: building.position, costs, queue, disabled });
  }
  return { complete: !!buildings && (snapshot.buildingCount ?? buildings.length) === buildings.length, yards, owned };
}
