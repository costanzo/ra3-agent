import type { Structure, TrainableKind, UnitKind, VehicleKind } from './index';

// Keep the adapter's exact recognition rules separate from query-only aliases.
export const UNIT_KINDS: ReadonlyMap<string, UnitKind> = new Map([
  ['Peacekeeper', 'peacekeeper'],
  ['0x139CBC97', 'peacekeeper'],
  ['JavelinSoldier', 'javelin'],
  ['0x9C5D3BB8', 'javelin'],
  ['AttackDog', 'attack_dog'],
  ['0xDDFC28DE', 'attack_dog'],
]);

export const VEHICLES: ReadonlyMap<string, VehicleKind> = new Map([
  ['0x1C331EB6', 'riptide'],
  ['0x4068B3D7', 'riptide'],
  ['0xBB06395A', 'ifv'],
  ['0x07B91527', 'guardian'],
]);

// Production-only aliases must not implicitly enlist engineers or vehicles as infantry.
export const PRODUCTS: ReadonlyMap<string, TrainableKind> = new Map<string, TrainableKind>([
  ...UNIT_KINDS,
  ...VEHICLES,
  ['0xE1E9179B', 'engineer'],
  ['0xB74F8348', 'vindicator'],
]);

export const ALLIED_YARDS = new Set(['0x61A093F6', '0x3C2F364B', '0xECFE8555']);
export const CONSTRUCTION_YARDS = new Set([
  ...ALLIED_YARDS,
  'AlliedConstructionYard',
  'SovietConstructionYard',
  'JapanConstructionYard',
  '0xC16FF13F',
  '0x95D63EC0',
  '0x8B74D99F',
  '0x356FA3A9',
  '0x4580C4BD',
]);
export const STRUCTURES: ReadonlyMap<string, Structure> = new Map([
  ['0x89B86E3D', 'power_plant'],
  ['0x15FB0A56', 'power_plant'],
  ['0x261BE7D9', 'power_plant'],
  ['0x509BD329', 'barracks'],
  ['0x9841C73C', 'barracks'],
  ['0xD2F9ED39', 'barracks'],
  ['0x8ECE261C', 'refinery'],
  ['0xB8C56CA3', 'refinery'],
  ['0xD28A8AB1', 'refinery'],
  ['0x301A7EAE', 'refinery'],
  ['0x8209C058', 'war_factory'],
  ['0x3DC8001A', 'war_factory'],
  ['0x5B66BA3F', 'war_factory'],
  ['0x3C9FFD45', 'war_factory'],
  ['0x5B3008B7', 'airfield'],
  ['0x9D00C8D4', 'airfield'],
  ['0x02463532', 'airfield'],
  ['0xE4826FE8', 'airfield'],
]);

const aliases = new Map<string, string>([
  ...PRODUCTS,
  ...STRUCTURES,
  ['AlliedPowerPlant', 'power_plant'],
  ['AlliedBarracks', 'barracks'],
  ['AlliedRefinery', 'refinery'],
  ...Array.from(CONSTRUCTION_YARDS, id => [id, 'construction_yard'] as const),
]);

export function queryType(typeId: string | undefined): string | undefined {
  return typeId === undefined ? undefined : (aliases.get(typeId) ?? typeId);
}
