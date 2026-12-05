import type { Snapshot } from '../../feed';
import { openingSteps, type OpeningKind } from '../../opening-plan';
import type { ConstructionView, ConstructionYard } from './world';

const ALLIED_YARDS = new Set(['0x61A093F6', '0x3C2F364B', '0xECFE8555']);
const STRUCTURES = new Map<string, OpeningKind>([
  ['0x89B86E3D', 'power_plant'], ['0x15FB0A56', 'power_plant'], ['0x261BE7D9', 'power_plant'],
  ['0x509BD329', 'barracks'], ['0x9841C73C', 'barracks'], ['0xD2F9ED39', 'barracks'],
  ['0x8ECE261C', 'refinery'], ['0xB8C56CA3', 'refinery'], ['0xD28A8AB1', 'refinery'], ['0x301A7EAE', 'refinery'],
]);

export function openingKind(typeId: string): OpeningKind | undefined {
  return STRUCTURES.get(typeId);
}

export function readConstruction(snapshot: Snapshot): ConstructionView {
  const yards = new Map<string, ConstructionYard>();
  const owned: ConstructionView['owned'][number][] = [];
  const buildings = snapshot.buildings;
  for (const building of buildings ?? []) {
    const kind = openingKind(building.typeId);
    if (kind) owned.push({ kind, position: building.position });
    if (!building.instanceId || !ALLIED_YARDS.has(building.typeId) || !building.production) continue;
    const costs = new Map<OpeningKind, number>();
    for (const option of building.trainable ?? []) {
      const kind = openingKind(option.typeId);
      if (kind && option.structure) costs.set(kind, option.cost);
    }
    if (costs.size !== openingSteps.length) continue;
    const queue = building.production.map(item => ({
      kind: openingKind(item.typeId) ?? null,
      ready: item.state === 'ready_to_place',
    }));
    yards.set(building.instanceId, { id: building.instanceId, position: building.position, costs, queue });
  }
  return { complete: !!buildings && (snapshot.buildingCount ?? buildings.length) === buildings.length, yards, owned };
}
