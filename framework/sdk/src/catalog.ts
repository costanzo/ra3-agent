import { createCatalogIndex } from './catalog-index';
import { readCatalog } from './catalog-source';
import type { UnitProfile } from './unit-profile';
import type { WeaponCatalog } from './weapon-catalog';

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

export interface UnitDefinition extends GameObjectDefinition {
  readonly category: 'unit';
  readonly faction: Exclude<GameObjectDefinition['faction'], 'neutral'>;
}

export interface BuildingDefinition extends GameObjectDefinition {
  readonly category: 'building';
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

export interface CatalogVersion {
  readonly schemaVersion: number;
  readonly gameVersion: string;
  readonly sourceRevision: string;
  readonly contentHash: string;
}

export interface CatalogData {
  readonly objects: readonly (UnitDefinition | BuildingDefinition)[];
  readonly units: readonly UnitProfile[];
  readonly protocols: readonly ProtocolDefinition[];
  readonly veterancy: Readonly<{ veteranDamage: number; heroicRange: number; heroicRateOfFire: number }>;
  readonly shrinkRay: Readonly<{ damage: number; range: number; rateOfFire: number }>;
  readonly weaponCatalog: WeaponCatalog;
}

export interface CatalogPack {
  readonly version: CatalogVersion;
  readonly data: CatalogData;
}

/** Immutable template data. Availability and ownership come from the current frame. */
export const { data: gameCatalog, version: catalogVersion } = readCatalog();
export const catalog = createCatalogIndex(gameCatalog);

// Keep the original SDK entry points as aliases of the same queries.
export const { gameObject, unitProfile, isTrainableKind, isStructure, weaponLoadout, productName, queryType } = catalog;
