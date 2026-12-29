import { gameCatalog, unitProfile } from './catalog';
import { observedAirborne } from './capabilities';
import type { ArmorCondition, CrushLevels, LocomotorProfile } from './unit-profile';
import type { WeaponDamage } from './weapon-catalog';
import { targetDamageMultiplier, type WeaponTarget } from './weapons';

/** A snapshot unit or a static preview. Unspecified conditions use the base form. */
export interface UnitPreview extends WeaponTarget {
  readonly shrunk?: boolean;
  readonly alternateMode?: boolean;
  /** Force an XML ArmorSet, for example SECONDARY_DAMAGE for frozen armor. */
  readonly armorCondition?: ArmorCondition;
  /** Extra model conditions, distinct from object statuses. */
  readonly modelConditions?: readonly string[];
}

type Subject = UnitPreview | string;
function preview(subject: Subject): UnitPreview {
  return typeof subject === 'string' ? { typeId: subject } : subject;
}

/** Resolve an observed domain without interpreting submarine capability as a surfaced contact. */
export function unitDomain(unit: UnitPreview): WeaponTarget['domain'] {
  if (unit.domain) return unit.domain;
  if (unit.submerged) return 'submerged';
  if (unit.airborne) return 'air';
  const mode = unit.weaponMode;
  if (unit.submerged === undefined && (mode === '潜航' || unit.statuses?.includes('SUBMERGED'))) return 'submerged';
  if (unit.airborne === undefined && (observedAirborne(unit) || unit.statuses?.includes('AIRBORNE_TARGET')))
    return 'air';
  const profile = unitProfile(unit);
  if (profile?.kindOf.includes('SUBMARINE')) {
    if (unit.submerged === undefined && mode !== '水面' && !unit.statuses?.includes('SURFACED')) return;
    if (
      profile.kindOf.includes('TRANSFORMER') &&
      unit.airborne === undefined &&
      mode !== '海翼形态' &&
      !unit.statuses?.includes('SURFACED')
    )
      return;
    return 'water';
  }
  if (unit.overWater !== undefined) return unit.overWater ? 'water' : 'ground';
  if (mode === '水上形态' || mode === '水面') return 'water';
  if (mode === '陆地形态') return 'ground';
}

/** Select one locomotor. An ambiguous amphibious form needs its current surface. */
export function locomotorProfile(subject: Subject, condition?: string): LocomotorProfile | undefined {
  const profile = unitProfile(subject);
  if (!profile) return;
  const domain = unitDomain(preview(subject));
  const active =
    condition ?? (domain === 'air' && profile.speeds.some(s => s.condition === 'SUPERSONIC') ? 'SUPERSONIC' : 'NORMAL');
  const matches = profile.speeds.filter(s => {
    if (s.condition !== active) return false;
    if (!domain) return true;
    if (domain === 'air') return s.surfaces.includes('AIR');
    if (domain === 'ground') return s.surfaces.includes('GROUND');
    return s.surfaces.includes('WATER') || s.surfaces.includes('DEEP_WATER');
  });
  if (matches.length === 1) return matches[0];
}

/** Resolve a single armor binding. Do not assume a priority between overlapping special sets. */
export function armorProfile(subject: Subject) {
  const profile = unitProfile(subject);
  if (!profile) return;
  const unit = preview(subject);
  if (unit.armorCondition) return profile.armors.find(a => a.condition === unit.armorCondition);
  const mode = unit.weaponMode;
  const active = profile.armors.filter(a => {
    switch (a.condition) {
      case 'SHRINK_EFFECT':
        return unit.shrunk ?? unit.statuses?.includes('SHRUNK');
      case 'AIRBORNE':
        return unitDomain(unit) === 'air';
      case 'IN_SPIDER_HOLE':
        return mode === '掘地' || unit.statuses?.includes('IN_SPIDER_HOLE');
      case 'PLAYER_UPGRADE':
        return (
          profile.family === 'AlliedAntiInfantryInfantry' &&
          (unit.alternateMode ?? (mode === '盾牌' || unit.statuses?.includes('RIOT_SHIELDED')))
        );
    }
    return false;
  });
  if (!active.length) return profile.armors.find(a => a.condition === 'NORMAL');
  if (active.length === 1) return active[0];
}

/** Effective XML levels only. Speed, direction, contact, immunity and terrain still matter. */
export function crushProfile(subject: Subject): (CrushLevels & { readonly condition: string }) | undefined {
  const profile = unitProfile(subject);
  if (!profile) return;
  const unit = preview(subject);
  const flags = new Set(unit.modelConditions);
  if (unit.shrunk ?? unit.statuses?.includes('SHRUNK')) flags.add('SHRINK_EFFECT');
  if (unit.overWater ?? unitDomain(unit) === 'water') flags.add('OVER_WATER');
  if (
    profile.family === 'JapanAntiVehicleInfantry' &&
    (unit.weaponMode === '掘地' || unit.statuses?.includes('IN_SPIDER_HOLE'))
  )
    flags.add('USER_6');
  if (unit.weaponMode === '冲撞') {
    if (profile.family === 'JapanAntiVehicleVehicleTech3') flags.add('USER_6');
    if (profile.family === 'JapanAntiStructureShip') flags.add('USER_1');
  }
  const { crusherLevel, crushableLevel, conditions } = profile.crusher;
  // First match within a declaration. Cross-inheritance precedence has not been confirmed.
  const first = conditions.find(c => flags.has(c.condition));
  if (!first) return { crusherLevel, crushableLevel, condition: 'NORMAL' };
  if (conditions.some(c => c.source !== first.source && flags.has(c.condition))) return;
  return first;
}

export function crushMatchup(attacker: Subject, target: Subject) {
  const crusher = crushProfile(attacker);
  const defender = crushProfile(target);
  if (!crusher || !defender) return;
  const difference = crusher.crusherLevel - defender.crushableLevel;
  const comparison = difference > 0 ? 'higher' : difference < 0 ? 'lower' : 'equal';
  return { crusher, defender, comparison } as const;
}

export interface HitOptions {
  /** Leave unspecified for a range covering all three directions. */
  readonly side?: 'front' | 'side' | 'rear';
  /** One known, active target modifier. No assumption is made about stacking. */
  readonly armorModifier?: string;
}

// These modes activate an AttributeModifier, independently of any ArmorSet.
function modeModifier(target: UnitPreview) {
  const mode = target.weaponMode;
  switch (unitProfile(target)?.family) {
    case 'JapanAntiVehicleVehicleTech1':
      if (mode === '纳米装甲') return 'AttributeModifier_JapanAntiVehicleVehicleTech1EnergizedArmor';
      break;
    case 'SovietMiner':
      if (mode === '反应装甲') return 'AttributeModifier_ArmorUp';
      break;
    case 'AlliedAntiNavyShipTech1':
      if (target.alternateMode ?? mode === '黑洞装甲') return 'AttributeModifier_MagneticArmor';
  }
}

/**
 * One ordinary HP component of weaponProfiles(shooter, target), at full intensity.
 * No area falloff, repeated ticks, overkill, collision or projectile hit probability.
 */
export function estimateDamage(part: WeaponDamage, subject: Subject, options: HitOptions = {}) {
  if (part.unit || part.estimate || part.type === 'HEALING' || !Number.isFinite(part.value) || part.value < 0) return;
  const target = preview(subject);
  const armor = armorProfile(target);
  const targetMultiplier = targetDamageMultiplier(part, target);
  if (!armor || targetMultiplier === undefined) return;
  const active = modeModifier(target);
  if (active && options.armorModifier && active !== options.armorModifier) return;
  const modifier = active ?? options.armorModifier;
  const armorMultiplier = modifier === undefined ? 1 : gameCatalog.weaponCatalog.modifiers[modifier]?.armor;
  if (armorMultiplier === undefined) return;
  const percent = Object.hasOwn(armor.damage, part.type) ? armor.damage[part.type]! : armor.default;
  const amount = part.value * targetMultiplier * (percent / 100) * (armor.scalar / 100) * armorMultiplier;
  const hits = { front: amount, side: amount * (armor.side / 100), rear: amount * (armor.rear / 100) };
  const values = options.side ? [hits[options.side]] : Object.values(hits);
  const min = Math.min(...values);
  const max = Math.max(...values);
  return {
    armor,
    percent,
    targetMultiplier,
    modifier,
    armorMultiplier,
    hits,
    min,
    max,
    damage: min === max ? min : undefined,
  } as const;
}
