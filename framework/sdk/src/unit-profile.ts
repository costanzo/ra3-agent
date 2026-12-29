import type { UnitTemplate } from './generated/catalog';

export interface CrushLevels {
  readonly crusherLevel: number;
  readonly crushableLevel: number;
}

export interface CrusherInfo extends CrushLevels {
  readonly weapon: string | null;
  readonly minVelocityPercent: number;
  readonly decelerationPercent: number;
  readonly equalLevelProps: boolean;
  /** Source order within each XML declaration matters. */
  readonly conditions: readonly (CrushLevels & { readonly source: string; readonly condition: string })[];
}

export type ArmorCondition =
  | 'NORMAL'
  | 'PLAYER_UPGRADE'
  | 'SECONDARY_DAMAGE'
  | 'AIRBORNE'
  | 'IN_SPIDER_HOLE'
  | 'SHRINK_EFFECT';

/** All numeric armor values are damage taken in percent, including the directional factors. */
export interface ArmorProfile {
  readonly id: string;
  readonly condition: ArmorCondition;
  readonly default: number;
  readonly side: number;
  readonly rear: number;
  readonly scalar: number;
  readonly damage: Readonly<Partial<Record<string, number>>>;
}

export interface LocomotorProfile {
  readonly condition: string;
  readonly locomotor: string;
  readonly surfaces: readonly string[];
  /** Nominal speed, independent of current velocity. */
  readonly value: number;
  readonly turnSeconds: number;
  readonly damagedTurnSeconds: number;
  readonly accelerationSeconds: number;
  readonly brakingSeconds: number;
  readonly damagedSpeedPercent: number;
  readonly canReverse: boolean;
}

export interface UnitGeometry {
  readonly type: 'BOX' | 'CYLINDER';
  readonly majorRadius: number;
  readonly minorRadius: number | null;
  readonly height: number;
  readonly offset: Readonly<{ x: number; y: number; z: number }>;
}

/** A single XML form, including forms that cannot be trained or controlled. */
export interface UnitProfile {
  readonly template: UnitTemplate;
  readonly family: UnitTemplate;
  readonly name: string;
  readonly english: string;
  readonly faction: 'allies' | 'soviet' | 'japan';
  readonly path: string;
  readonly category: 'infantry' | 'naval' | 'vehicle' | 'support' | 'air' | 'core' | 'campaign' | 'spawned';
  readonly kindOf: readonly string[];
  readonly price: number | null;
  readonly requirements: readonly { readonly kind: string; readonly id: string }[];
  readonly buildSeconds: number | null;
  readonly health: number;
  readonly sight: number;
  readonly shroudRange: number;
  readonly detectionRange: number | null;
  readonly transportCapacity: number | null;
  readonly crusher: CrusherInfo;
  readonly geometry: readonly UnitGeometry[];
  readonly speeds: readonly LocomotorProfile[];
  readonly armors: readonly ArmorProfile[];
  /** Powers in the unit family. The current actor's abilities determine dispatch permission. */
  readonly powers: readonly { readonly id: string; readonly target: string; readonly reload: number | null }[];
}
