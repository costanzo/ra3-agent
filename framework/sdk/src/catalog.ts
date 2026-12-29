import type { UnitKind, VehicleKind } from './index';
import {
  objects,
  units,
  protocols,
  shrinkRay,
  veterancy,
  weaponCatalog,
  type Structure,
  type TrainableKind,
} from './generated/catalog';

export type AbilityTargetKind = 'none' | 'position' | 'enemy_vehicle' | 'infantry';
export interface AbilityDefinition {
  readonly id: string;
  readonly label: string;
  readonly target: AbilityTargetKind;
}

/** Base order limits in world units. Weapon overrides describe the XML reach where it differs. */
export interface WeaponDefinition {
  readonly range: number;
  readonly air: number | null;
  readonly weaponRange?: number;
  readonly weaponAir?: number;
  readonly minimumRange?: number;
  readonly damage?: number;
  readonly airDamage?: number;
}

export interface GameObjectDefinition {
  readonly id: string;
  readonly name: string;
  readonly template: string;
  readonly kind: string;
  readonly faction: 'allies' | 'soviet' | 'japan' | 'neutral';
  readonly category: 'unit' | 'building';
  readonly variants?: readonly string[];
  readonly demo?: string;
  readonly yard?: boolean;
  readonly deploysYard?: boolean;
  /** Canonical building ID produced by deploying a mobile core. */
  readonly deploysInto?: string;
  readonly water?: boolean;
  readonly control?: 'infantry' | 'vehicle' | 'aircraft';
  readonly attack?: WeaponDefinition & {
    readonly airOnly?: boolean;
    /** Null means the alternate mode has no attack weapon. */
    readonly alternate?: WeaponDefinition | null;
  };
  readonly abilities?: readonly AbilityDefinition[];
  readonly mode?: Readonly<{ normal: string; alternate: string }>;
  readonly cost?: number;
  readonly products?: readonly string[];
  readonly requires?: readonly string[];
  readonly upgrade?: Readonly<{ anyOf: readonly string[]; label: string }>;
}

export interface ProtocolDefinition {
  readonly id: string;
  readonly name: string;
  readonly faction: Exclude<GameObjectDefinition['faction'], 'neutral'>;
  readonly active: boolean;
  readonly family: number;
  readonly rank: number;
  readonly opening?: string;
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Static metadata only. Availability always comes from the current frame. */
export const gameCatalog = freeze({ objects, units, protocols, veterancy, shrinkRay, weaponCatalog });
const byKey = new Map<string, GameObjectDefinition>();
const profiles = new Map<string, (typeof units)[number]>();
const trained = new Set<string>();
const built = new Set<string>();
const productIds = new Set(objects.flatMap(item => item.products ?? []));
export const UNIT_KINDS = new Map<string, UnitKind>();
export const VEHICLES = new Map<string, VehicleKind>();
export const PRODUCTS = new Map<string, TrainableKind>();
export const STRUCTURES = new Map<string, Structure>();
export const CONSTRUCTION_YARDS = new Set<string>();
export const BUILDERS = new Set<string>();

for (const entry of objects) {
  const { id, template, kind, demo, variants = [] } = entry;
  const ids = [id, ...variants];
  for (const key of [...ids, template, kind, demo]) if (key && !byKey.has(key)) byKey.set(key, entry);
  if (entry.yard) for (const key of [...ids, template, demo]) if (key) CONSTRUCTION_YARDS.add(key);
  if (entry.control === 'infantry') {
    UNIT_KINDS.set(id, kind as UnitKind);
    if (demo) UNIT_KINDS.set(demo, kind as UnitKind);
  }
  if (entry.control === 'vehicle') VEHICLES.set(id, kind as VehicleKind);
  if (!productIds.has(id)) continue;
  if (entry.category === 'unit') {
    trained.add(kind);
    PRODUCTS.set(id, kind as TrainableKind);
    if (demo) PRODUCTS.set(demo, kind as TrainableKind);
  } else {
    built.add(kind);
    for (const key of ids) STRUCTURES.set(key, kind as Structure);
  }
}
for (const o of objects) {
  if (o.products?.some(id => STRUCTURES.has(id))) {
    for (const id of [o.id, ...(o.variants ?? [])]) BUILDERS.add(id);
  }
}

// Display names resolve to the family's base template. Exact IDs always retain their variant.
for (const profile of units) {
  profiles.set(profile.template, profile);
  if (profile.template !== profile.family) continue;
  const definition = byKey.get(profile.template);
  for (const alias of [profile.name, profile.english]) {
    profiles.set(alias, profile);
    if (definition && !byKey.has(alias)) byKey.set(alias, definition);
  }
}

/** Static data for one exact template. Includes non-trainable and spawned forms. */
export function unitProfile(unit: string | { readonly typeId?: string; readonly kind?: string } | undefined) {
  const key = typeof unit === 'string' ? unit : (unit?.typeId ?? unit?.kind);
  return key === undefined ? undefined : profiles.get(byKey.get(key)?.template ?? key);
}

export function isTrainableKind(value: unknown): value is TrainableKind {
  return typeof value === 'string' && trained.has(value);
}

export function isStructure(value: unknown): value is Structure {
  return typeof value === 'string' && built.has(value);
}

export function gameObject(type: string | undefined) {
  return type === undefined ? undefined : byKey.get(type);
}

/** An empty slots array is distinct from an unknown or unmapped template. */
export function weaponLoadout(type: string | undefined) {
  const name = gameObject(type)?.template ?? unitProfile(type)?.template ?? type;
  if (name && Object.hasOwn(weaponCatalog.loadouts, name)) return weaponCatalog.loadouts[name];
}

export function productName(type: string): string {
  return gameObject(type)?.name ?? type;
}

export function queryType(typeId: string | undefined): string | undefined {
  if (typeId && CONSTRUCTION_YARDS.has(typeId)) return 'construction_yard';
  return gameObject(typeId)?.kind ?? typeId;
}
