interface EffectCondition {
  /** Index into the weapon's filters, including any parent projectile conditions. */
  readonly filter?: number;
  readonly requiredUpgrade?: string;
  readonly forbiddenUpgrade?: string;
}

/** A single XML damage component, before armor. Do not sum mutually exclusive effects. */
export interface WeaponDamage extends EffectCondition {
  readonly source: string;
  readonly mechanism: string;
  readonly type: string;
  readonly value: number;
  readonly unit?: 'percentMaxHealth' | 'secondary';
  readonly radius?: number;
  readonly minRadius?: number;
  /** Raw DamageTaperOff parameter. No falloff curve is assumed. */
  readonly damageTaperOff?: number;
  readonly lineWidth?: number;
  /** XML DamageArc in degrees. Defaults to 360. */
  readonly arcDegrees?: number;
  /** Radius is centered on the firing object when true. */
  readonly atSelfPosition?: boolean;
  /** RadiusDamageAffects flags from the actual payload. Defaults to ENEMIES. */
  readonly radiusAffects?: readonly string[];
  /** Target-specific factors, before armor and independent of the nominal value. */
  readonly targetScalars?: readonly { readonly multiplier: number; readonly filter: WeaponFilter }[];
  readonly delay?: number;
  readonly interval?: number;
  readonly duration?: number;
  /** Sourced from WeaponAiHintInfo instead of a direct warhead. */
  readonly estimate?: boolean;
}

export interface WeaponFilter {
  readonly parent?: number;
  readonly source: string;
  readonly mechanism: string;
  readonly rule: string;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly includeThings?: readonly string[];
  readonly excludeThings?: readonly string[];
  readonly status?: readonly string[];
  readonly forbiddenStatus?: readonly string[];
  readonly relationship?: readonly string[];
}

export interface WeaponTemplate {
  readonly range: number;
  readonly minRange: number;
  readonly continueRange?: number;
  readonly scaleRangeByAmmo?: boolean;
  readonly canFireWhileMoving?: boolean;
  /** This weapon has a separate owner-only kill effect when triggered. */
  readonly killsOwner?: boolean;
  readonly targets: readonly string[];
  readonly forbiddenTargets: readonly string[];
  readonly requiredStatus?: readonly string[];
  readonly forbiddenStatus?: readonly string[];
  readonly incompatibleModifiers: readonly string[];
  readonly modifiers?: readonly (EffectCondition & { readonly id: string })[];
  readonly filters?: readonly WeaponFilter[];
  readonly clip: number;
  readonly reloadType?: string;
  readonly windupType?: string;
  /** Base [min, max] in seconds. A clip size of zero means unlimited. */
  readonly timings: Readonly<Partial<Record<'firing' | 'between' | 'windup' | 'reload', readonly [number, number]>>>;
  readonly damage: readonly WeaponDamage[];
}

interface WeaponBinding {
  readonly weapon: string;
  readonly requires?: readonly string[];
  readonly forbids?: readonly string[];
}

export interface WeaponSlot extends WeaponBinding {
  readonly slot: string;
  readonly slotId: string;
  readonly order: string;
  readonly upgrade?: string;
  readonly role: 'combat' | 'support' | 'dummy';
}

export interface WeaponEffect extends WeaponBinding {
  readonly module: string;
  readonly power?: string;
  readonly role: 'ability' | 'death' | 'crush' | 'collision' | 'effect';
}

export interface WeaponLoadout {
  readonly path: string;
  readonly kindOf: readonly string[];
  readonly maxVeterancy: number;
  readonly slots: readonly WeaponSlot[];
  readonly statusUpgrades?: Readonly<Record<string, readonly string[]>>;
  readonly garrison?: number;
  readonly effects?: readonly WeaponEffect[];
}

export interface WeaponModifier {
  readonly statuses?: readonly string[];
  readonly armor?: number;
  readonly range?: number;
  readonly damage?: number;
  readonly rateOfFire?: number;
}

export interface WeaponCatalog {
  readonly sourceRevision: string;
  readonly unmapped: readonly string[];
  readonly weapons: Readonly<Record<string, WeaponTemplate>>;
  readonly modifiers: Readonly<Record<string, WeaponModifier>>;
  readonly loadouts: Readonly<Record<string, WeaponLoadout>>;
}
