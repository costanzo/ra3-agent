import type { UnitProfile } from './unit-profile';
import type { WeaponCatalog, WeaponFilter } from './weapon-catalog';

export const isText = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
export const isRecord = (value: unknown) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const isStringList = (value: unknown) => Array.isArray(value) && value.every(isText);
export const optionalFlag = (value: unknown) => value === undefined || typeof value === 'boolean';

const optionalStrings = (value: unknown) => value === undefined || isStringList(value);
const nonnegative = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const optionalNumber = (value: unknown) => value === undefined || nonnegative(value);
const nullableNumber = (value: unknown) => value === null || nonnegative(value);
const indexWithin = (value: number | undefined, length: number) =>
  value === undefined || (Number.isInteger(value) && value >= 0 && value < length);

// Validate array shapes before calling SDK queries that assume every member has the declared type.
function rows<T>(items: readonly T[], valid: (item: T, index: number) => boolean) {
  return Array.isArray(items) && items.every((item, i) => isRecord(item) && valid(item, i));
}

export function validateWeaponData({ loadouts, weapons, modifiers, unmapped }: WeaponCatalog) {
  if (![loadouts, weapons, modifiers].every(isRecord) || !isStringList(unmapped))
    throw new Error('Invalid weapon catalog');
  const knownWeapon = (key: string) => isText(key) && Object.hasOwn(weapons, key);
  const knownModifier = (key: string) => isText(key) && Object.hasOwn(modifiers, key);
  for (const [name, entry] of Object.entries(loadouts)) {
    const { slots, effects = [], statusUpgrades = {} } = entry ?? {};
    if (
      !isText(entry?.path) ||
      !isStringList(entry.kindOf) ||
      !nonnegative(entry.maxVeterancy) ||
      !optionalNumber(entry.garrison) ||
      !isRecord(statusUpgrades) ||
      !Object.values(statusUpgrades).every(isStringList) ||
      !rows(slots, s => [s.slot, s.slotId, s.order].every(isText) && ['combat', 'support', 'dummy'].includes(s.role)) ||
      !rows(effects, e => isText(e.module) && ['ability', 'death', 'crush', 'collision', 'effect'].includes(e.role))
    )
      throw new Error('Invalid weapon loadout ' + name);
    for (const binding of [...slots, ...effects]) {
      if (!knownWeapon(binding.weapon)) throw new Error('Unknown weapon ' + binding.weapon + ' on ' + name);
      if (![binding.requires, binding.forbids].every(optionalStrings))
        throw new Error('Invalid weapon binding on ' + name);
    }
  }
  for (const [name, m] of Object.entries(modifiers)) {
    if (
      !isRecord(m) ||
      !optionalStrings(m.statuses) ||
      ![m.damage, m.rateOfFire, m.range, m.armor].every(optionalNumber)
    )
      throw new Error('Invalid weapon modifier ' + name);
  }
  function validFilter(f: WeaponFilter, index: number) {
    return (
      knownWeapon(f?.source) &&
      isText(f.mechanism) &&
      isText(f.rule) &&
      indexWithin(f.parent, index) &&
      [f.include, f.exclude, f.includeThings, f.excludeThings, f.status, f.forbiddenStatus, f.relationship].every(
        optionalStrings,
      )
    );
  }
  for (const [name, weapon] of Object.entries(weapons)) {
    const { filters = [], damage, timings } = weapon ?? {};
    if (
      !nonnegative(weapon?.minRange) ||
      !nonnegative(weapon.range) ||
      weapon.range < weapon.minRange ||
      !optionalNumber(weapon.continueRange) ||
      !nonnegative(weapon.clip) ||
      ![weapon.targets, weapon.forbiddenTargets, weapon.incompatibleModifiers].every(isStringList) ||
      !weapon.incompatibleModifiers.every(knownModifier) ||
      ![weapon.requiredStatus, weapon.forbiddenStatus].every(optionalStrings) ||
      ![weapon.scaleRangeByAmmo, weapon.canFireWhileMoving, weapon.killsOwner].every(optionalFlag) ||
      !isRecord(timings) ||
      !Object.values(timings).every(t => Array.isArray(t) && t.length === 2 && t.every(nonnegative) && t[0] <= t[1]) ||
      !rows(filters, validFilter) ||
      !rows(weapon.modifiers ?? [], m => knownModifier(m.id) && indexWithin(m.filter, filters.length)) ||
      !rows(
        damage,
        d =>
          knownWeapon(d.source) &&
          isText(d.mechanism) &&
          isText(d.type) &&
          Number.isFinite(d.value) &&
          indexWithin(d.filter, filters.length) &&
          (d.unit === undefined || ['secondary', 'percentMaxHealth'].includes(d.unit)) &&
          [d.radius, d.minRadius, d.damageTaperOff, d.lineWidth, d.arcDegrees, d.delay, d.interval, d.duration].every(
            optionalNumber,
          ) &&
          [d.atSelfPosition, d.estimate].every(optionalFlag) &&
          optionalStrings(d.radiusAffects) &&
          rows(d.targetScalars ?? [], s => nonnegative(s.multiplier) && validFilter(s.filter, 0)),
      )
    )
      throw new Error('Invalid weapon ' + name);
  }
}

export function validUnitDetails(form: UnitProfile) {
  const { crusher, armors, geometry, speeds } = form;
  return (
    [
      form.health,
      form.sight,
      form.shroudRange,
      crusher?.crusherLevel,
      crusher?.crushableLevel,
      crusher?.minVelocityPercent,
      crusher?.decelerationPercent,
    ].every(nonnegative) &&
    [form.price, form.buildSeconds, form.detectionRange, form.transportCapacity].every(nullableNumber) &&
    typeof crusher.equalLevelProps === 'boolean' &&
    rows(
      crusher.conditions,
      c => isText(c.source) && isText(c.condition) && [c.crusherLevel, c.crushableLevel].every(nonnegative),
    ) &&
    rows(form.requirements, r => isText(r.kind) && isText(r.id)) &&
    rows(form.powers, p => isText(p.id) && isText(p.target) && nullableNumber(p.reload)) &&
    rows(
      geometry,
      g =>
        ['BOX', 'CYLINDER'].includes(g.type) &&
        [g.majorRadius, g.height].every(nonnegative) &&
        nullableNumber(g.minorRadius) &&
        [g.offset?.x, g.offset?.y, g.offset?.z].every(Number.isFinite),
    ) &&
    geometry.length > 0 &&
    rows(
      speeds,
      s =>
        isText(s.condition) &&
        isText(s.locomotor) &&
        isStringList(s.surfaces) &&
        typeof s.canReverse === 'boolean' &&
        [
          s.value,
          s.turnSeconds,
          s.damagedTurnSeconds,
          s.accelerationSeconds,
          s.brakingSeconds,
          s.damagedSpeedPercent,
        ].every(nonnegative),
    ) &&
    speeds.length > 0 &&
    rows(
      armors,
      a =>
        isText(a.id) &&
        ['NORMAL', 'PLAYER_UPGRADE', 'SECONDARY_DAMAGE', 'AIRBORNE', 'IN_SPIDER_HOLE', 'SHRINK_EFFECT'].includes(
          a.condition,
        ) &&
        isRecord(a.damage) &&
        [a.default, a.scalar, a.side, a.rear, ...Object.values(a.damage)].every(nonnegative),
    ) &&
    armors.some(a => a.condition === 'NORMAL') &&
    new Set(armors.map(a => a.condition)).size === armors.length
  );
}
