import type { WeaponState } from './index';
import { gameCatalog, gameObject, weaponLoadout } from './catalog';
import { flightMode } from './capabilities';
import type {
  WeaponDamage,
  WeaponFilter,
  WeaponLoadout,
  WeaponModifier,
  WeaponSlot,
  WeaponTemplate,
} from './weapon-catalog';

/** Observation fields plus optional XML conditions supplied by the caller for a preview. */
export interface WeaponUser extends WeaponState {
  readonly typeId?: string;
  readonly kind?: string;
  readonly submerged?: boolean;
  readonly overWater?: boolean;
  readonly airborne?: boolean;
  readonly alternateMode?: boolean;
  readonly containment?: 'transported' | 'garrisoned';
  readonly garrisoned?: boolean;
  readonly statuses?: readonly string[];
  readonly upgrades?: readonly string[];
  readonly modifiers?: readonly string[];
}

export interface WeaponTarget {
  readonly typeId?: string;
  readonly kind?: string;
  readonly targetKind?: 'infantry' | 'vehicle' | 'aircraft' | 'building';
  readonly airborne?: boolean;
  readonly submerged?: boolean;
  readonly overWater?: boolean;
  readonly domain?: 'ground' | 'water' | 'air' | 'submerged';
  /** Relationship to the firing player, for conditional damage scalars. */
  readonly relationship?: 'ALLIES' | 'ENEMIES' | 'NEUTRALS' | 'SELF';
  readonly statuses?: readonly string[];
  readonly weaponMode?: string;
}

export interface WeaponProfile {
  readonly id: string;
  readonly slot: WeaponSlot;
  readonly weapon: WeaponTemplate;
  readonly range: number;
  readonly minimumRange: number;
  readonly rateOfFireMultiplier: number;
  /** Adjusted damage components. Their radii, conditions and units can differ. */
  readonly damageParts: readonly WeaponDamage[];
  /** Applied by this weapon, such as marking a target with the Guardian's designator. */
  readonly appliedModifiers: readonly string[];
  /** Only defined for a single ordinary HP value or a known non-damaging designator. */
  readonly damage?: number;
}

// Labels come from the Steam profile. Keep the SDK preview independent of native toggle permission.
const toggles: Readonly<Record<string, string>> = {
  AlliedAntiStructureVehicle: '护盾开启',
  SovietAntiInfantryInfantry: '燃烧瓶',
  SovietAntiVehicleInfantry: '磁性地雷',
  SovietHeavyAntiVehicleInfantry: '电磁干扰',
  SovietAntiVehicleVehicleTech2: '电磁干扰',
  SovietAntiVehicleVehicleTech3: '磁力鱼叉',
  SovietAntiStructureVehicle: '集束弹头',
  SovietAntiStructureShip: '快速发射',
  SovietBaseDefenseAdvanced: '协助攻击',
  JapanAntiVehicleInfantryTech3: '瘫痪鞭',
  JapanAntiVehicleVehicleTech1: '纳米装甲',
  JapanMiner: '武装',
  JapanBaseDefense: '防空',
};

// The spelling "Uprade" and "Missle" comes from EA's UpgradeTemplate identifiers.
const passenger: Readonly<Record<string, string>> = {
  高射炮: 'FlakTrooper',
  反装甲导弹: 'MissleTrooper',
  等离子炮: 'PlasmaBazooka',
  心灵攻击: 'PsyonicCrush',
  维修: 'Repair',
  声波: 'Roar',
  霰弹枪: 'Shotgun',
  手里剑: 'Shuriken',
  磁暴武器: 'TeslaTrooper',
  动员兵机枪: 'MachineGun',
  帝国武士机枪: 'JapanMachineGun',
  金枪: 'GoldenGun',
  狙击: 'SovietCommando',
  双枪: 'Pistol',
};

function conditions(user: WeaponUser, name: string, loadout: WeaponLoadout) {
  const statuses = new Set(user.statuses);
  const upgrades = new Set(user.upgrades);
  const modifiers = new Set(user.modifiers);
  for (const id of modifiers)
    for (const status of gameCatalog.weaponCatalog.modifiers[id]?.statuses ?? []) statuses.add(status);
  const base = name.replace(/_(Naval|Ground|Ambush)$/, '');
  const mode = user.weaponMode;
  const alternate = gameObject(base)?.mode?.alternate ?? toggles[base];
  const switched = (label: string) => user.alternateMode ?? mode === label;
  const rank = loadout.maxVeterancy === 3 ? user.veterancy : 0;
  if (rank === 1 || rank === 2 || rank === 3) modifiers.add('Unit_Veteran');
  if (rank === 3) {
    modifiers.add('Unit_Heroic');
    upgrades.add('Upgrade_Veterancy_HEROIC');
  }
  if (
    (user.garrisoned || (user.containment === 'garrisoned' && user.noAttack === false)) &&
    loadout.kindOf.includes('INFANTRY')
  )
    statuses.add('INSIDE_GARRISON');
  if (statuses.has('INSIDE_GARRISON')) modifiers.add('AttributeModifier_Garrisoned');
  if (user.shrunk && loadout.kindOf.includes('VEHICLE') && !loadout.kindOf.includes('AIRCRAFT')) statuses.add('SHRUNK');
  if (statuses.has('SHRUNK') && !modifiers.has('AttributeMod_AlliedSupportAircraftShrinkRay_HighTechnology'))
    modifiers.add('AttributeMod_AlliedSupportAircraftShrinkRay');
  if (alternate && switched(alternate)) statuses.add('GENERIC_TOGGLE_STATE');
  if (user.overWater ?? mode === '水上形态') statuses.add('WATER_LOCOMOTOR_ACTIVE');
  else if (user.overWater === false) statuses.delete('WATER_LOCOMOTOR_ACTIVE');
  if (upgrades.has('Upgrade_JapanAdvancedMissilePacks')) statuses.add('ADVANCED_MISSILE_PACKS');
  switch (base) {
    case 'AlliedAntiAirVehicleTech1':
    case 'AlliedBaseDefense':
      if (mode && mode !== '导弹') {
        statuses.add('CONTAINER_OCCUPIED');
        if (Object.hasOwn(passenger, mode)) upgrades.add('Uprade_IFV_' + passenger[mode]);
      }
      if (Array.from(upgrades).some(id => id.startsWith('Uprade_IFV_'))) statuses.add('CONTAINER_OCCUPIED');
      break;
    case 'SovietAntiVehicleVehicleTech1':
      // The Hammer's XML requires the toggle bit for its regular cannon.
      if (!switched('吸血光束') && !statuses.has('SWITCHED_WEAPONS')) statuses.add('GENERIC_TOGGLE_STATE');
      break;
    case 'SovietAntiStructureShip':
      if (statuses.has('GENERIC_TOGGLE_STATE')) modifiers.add('AttributeModifier_RapidLaunch');
      break;
    case 'SovietScoutVehicle':
      if (switched('静滞射线')) statuses.add('WEAPON_UPGRADED_02');
      if (!statuses.has('WEAPON_UPGRADED_02')) statuses.add('WEAPON_UPGRADED_01');
      break;
    case 'SovietAntiNavyShipTech2':
    case 'JapanNavyScoutShip':
      if (user.alternateMode) statuses.add('SUBMERGED');
      if (mode === '自爆突袭') statuses.add('SPECIAL_ABILITY_PACKING_UNPACKING_OR_USING');
      break;
    case 'JapanAntiAirShip':
    case 'JapanAntiAirVehicleTech1':
    case 'JapanAntiInfantryVehicle':
      if (user.airborne ?? user.alternateMode ?? flightMode(mode)) statuses.add('TRANSFORMATION_TOGGLE_STATE');
      else if (user.airborne === false) statuses.delete('TRANSFORMATION_TOGGLE_STATE');
      if (statuses.has('TRANSFORMATION_TOGGLE_STATE')) statuses.add('AIRBORNE_TARGET');
      break;
    case 'JapanAntiVehicleInfantry':
      if (switched('掘地') || statuses.has('IN_SPIDER_HOLE')) statuses.add('NO_ATTACK');
      break;
    case 'JapanAntiInfantryInfantry':
      if (switched('武士刀冲锋')) statuses.add('WEAPON_UPGRADED_02');
      break;
    case 'JapanAntiStructureShip':
    case 'JapanAntiVehicleVehicleTech3':
      if (switched('冲撞')) statuses.add('SPECIALABILITY_ACTIVE');
      break;
  }
  if (loadout.statusUpgrades)
    for (const upgrade of upgrades)
      if (Object.hasOwn(loadout.statusUpgrades, upgrade))
        for (const flag of loadout.statusUpgrades[upgrade]) statuses.add(flag);
  // A Sea-Wing's sea form alone cannot distinguish submerged and surfaced firing states.
  if (
    user.submerged ??
    (!user.airborne && user.alternateMode !== false && mode === '潜航' && loadout.kindOf.includes('SUBMARINE'))
  )
    statuses.add('SUBMERGED');
  else if (user.submerged === false || user.airborne) statuses.delete('SUBMERGED');
  if (statuses.has('SUBMERGED') || user.airborne === false) statuses.delete('AIRBORNE_TARGET');
  else if (user.airborne) statuses.add('AIRBORNE_TARGET');
  if (statuses.has('SUBMERGED') || statuses.has('AIRBORNE_TARGET')) statuses.delete('SURFACED');
  else if (loadout.kindOf.includes('SUBMARINE')) statuses.add('SURFACED');
  return { statuses, upgrades, modifiers };
}

function targetInfo(target: WeaponTarget) {
  const type = target.typeId ?? target.kind;
  const name = gameObject(type)?.template ?? type;
  const kinds = new Set(weaponLoadout(name)?.kindOf);
  const statuses = new Set(target.statuses);
  if (target.targetKind === 'building') kinds.add('STRUCTURE');
  if (target.targetKind === 'vehicle') kinds.add('VEHICLE');
  if (target.targetKind === 'infantry') kinds.add('INFANTRY');
  if (target.targetKind === 'aircraft') kinds.add('AIRCRAFT');
  const mode = target.weaponMode;
  if (mode === '盾牌') statuses.add('RIOT_SHIELDED');
  if (mode === '掘地') statuses.add('IN_SPIDER_HOLE');
  const submerged = target.submerged ?? (!target.airborne && (mode === '潜航' || statuses.has('SUBMERGED')));
  const air =
    target.airborne ??
    (kinds.has('AIRCRAFT') || name === 'JapanScoutInfantry' || statuses.has('AIRBORNE_TARGET') || flightMode(mode));
  const water = target.overWater ?? (kinds.has('SHIP') || kinds.has('SUBMARINE') || mode === '水上形态');
  const domain = target.domain ?? (submerged ? 'submerged' : air ? 'air' : water ? 'water' : 'ground');
  statuses.delete('SUBMERGED');
  statuses.delete('SURFACED');
  statuses.delete('AIRBORNE_TARGET');
  if (domain === 'water' && kinds.has('SUBMARINE')) statuses.add('SURFACED');
  const masks = new Set<string>();
  if (domain === 'air') {
    statuses.add('AIRBORNE_TARGET');
    masks.add(kinds.has('INFANTRY') ? 'ANTI_AIRBORNE_INFANTRY' : 'ANTI_AIRBORNE_VEHICLE');
  } else if (domain === 'submerged') {
    statuses.add('SUBMERGED');
    masks.add('ANTI_SUBMERGED');
  } else if (kinds.has('STRUCTURE')) masks.add('ANTI_STRUCTURE');
  else {
    masks.add(domain === 'water' ? 'ANTI_WATER' : 'ANTI_GROUND');
    if (kinds.has('VEHICLE')) masks.add('ANTI_VEHICLE');
    if (kinds.has('INFANTRY')) masks.add('ANTI_INFANTRY');
  }
  return { kinds, name, masks, statuses, domain };
}

type TargetInfo = ReturnType<typeof targetInfo>;

function accepts(filter: WeaponFilter, { name, kinds, statuses }: TargetInfo) {
  if (name && filter.excludeThings?.includes(name)) return false;
  if (filter.forbiddenStatus?.some(flag => statuses.has(flag))) return false;
  if (filter.status?.some(flag => !statuses.has(flag))) return false;
  if (name && filter.includeThings?.includes(name)) return true;
  if (filter.exclude?.some(kind => kinds.has(kind))) return false;
  if (filter.include?.includes('BRIDGE') && !kinds.has('BRIDGE') && !kinds.has('BRIDGE_SEGMENT')) return false;
  // A broad domain alone cannot disambiguate infantry, armor and other KindOf filters.
  if (!kinds.size) return true;
  return !filter.include?.length || filter.include.some(kind => kinds.has(kind));
}

/** DamageScalarDetails for this component. Unknown target identity or relationship can leave it unresolved. */
export function targetDamageMultiplier(part: WeaponDamage, target: WeaponTarget): number | undefined {
  if (!part.targetScalars?.length) return 1;
  const info = targetInfo(target);
  for (const { multiplier, filter } of part.targetScalars) {
    if (filter.relationship?.length) {
      if (!target.relationship) return;
      if (!filter.relationship.includes(target.relationship)) continue;
    }
    if (filter.includeThings?.length) {
      if (!info.name) return;
      if (!filter.includeThings.includes(info.name)) continue;
    }
    if (filter.include?.length && !info.kinds.size) return;
    if (accepts(filter, info)) return multiplier;
  }
  return 1;
}

function compatible(weapon: WeaponTemplate, target: TargetInfo) {
  return (
    weapon.targets.some(mask => target.masks.has(mask)) && !weapon.forbiddenTargets.some(mask => target.masks.has(mask))
  );
}

function multiplier(modifiers: readonly WeaponModifier[], key: 'damage' | 'range' | 'rateOfFire') {
  let bonus = 1,
    penalty = 1;
  for (const mod of modifiers) {
    const factor = mod[key] ?? 1;
    if (factor >= 1) bonus += factor - 1;
    else penalty *= factor;
  }
  return bonus * penalty;
}

/** All active combat mounts. Omit target to include both surface and anti-air weapons. */
export function weaponProfiles(user: WeaponUser, target?: WeaponTarget): readonly WeaponProfile[] {
  const type = user.typeId ?? user.kind;
  const name = gameObject(type)?.template ?? type;
  const loadout = weaponLoadout(name);
  if (!name || !loadout?.slots.length || user.noAttack) return [];
  const { statuses, upgrades, modifiers } = conditions(user, name, loadout);
  if (statuses.has('NO_ATTACK')) return [];
  const info = target && targetInfo(target);
  const catalog = gameCatalog.weaponCatalog;
  const buffs = Array.from(modifiers, id => catalog.modifiers[id]).filter(Boolean);
  const reach = multiplier(buffs, 'range');
  const power = multiplier(buffs, 'damage');
  const rateOfFireMultiplier = multiplier(buffs, 'rateOfFire');
  const matches = (required?: readonly string[], forbidden?: readonly string[]) =>
    !required?.some(flag => !statuses.has(flag)) && !forbidden?.some(flag => statuses.has(flag));
  const result: WeaponProfile[] = [];
  for (const slot of loadout.slots) {
    if (
      slot.role !== 'combat' ||
      (slot.upgrade && !upgrades.has(slot.upgrade)) ||
      !matches(slot.requires, slot.forbids)
    )
      continue;
    const id = slot.weapon;
    const weapon = catalog.weapons[id];
    // These two base slots lack an explicit ForbiddenObjectStatus for the replacement.
    if (
      (id === 'AlliedFighterAircraftCannon' && statuses.has('WEAPON_UPGRADED_01')) ||
      (id === 'JapanAntiInfantryInfantryWeapon' && statuses.has('WEAPON_UPGRADED_02'))
    )
      continue;
    if (
      !matches(weapon.requiredStatus, weapon.forbiddenStatus) ||
      weapon.incompatibleModifiers.some(mod => modifiers.has(mod)) ||
      (info && !compatible(weapon, info))
    )
      continue;
    // Parents precede their payloads. A warhead cannot bypass a rejected projectile.
    const allowed: boolean[] = [];
    if (info && weapon.filters)
      for (const filter of weapon.filters)
        allowed.push((filter.parent === undefined || allowed[filter.parent]) && accepts(filter, info));
    const applies = (effect: Pick<WeaponDamage, 'filter' | 'requiredUpgrade' | 'forbiddenUpgrade'>) =>
      (!info || effect.filter === undefined || allowed[effect.filter]) &&
      (!effect.requiredUpgrade || upgrades.has(effect.requiredUpgrade)) &&
      (!effect.forbiddenUpgrade || !upgrades.has(effect.forbiddenUpgrade));
    const damageParts = weapon.damage
      .filter(applies)
      .map(part => (part.unit || power === 1 ? part : { ...part, value: part.value * power }));
    const appliedModifiers = weapon.modifiers?.filter(applies).map(mod => mod.id) ?? [];
    if (
      allowed.length &&
      !allowed.some((hit, i) => hit && !weapon.filters?.some(child => child.parent === i)) &&
      !damageParts.some(part => !part.estimate) &&
      !appliedModifiers.length
    )
      continue;
    const damage =
      damageParts.length === 1 && !damageParts[0].unit && !damageParts[0].estimate
        ? damageParts[0].value
        : id === 'AlliedAntiVehicleVehicleTech1TargetPainter'
          ? 0
          : undefined;
    result.push({
      id,
      slot,
      weapon,
      range: weapon.range * reach,
      minimumRange: weapon.minRange,
      rateOfFireMultiplier,
      damageParts,
      appliedModifiers,
      damage,
    });
  }
  return result;
}

/** Shared firing window for a target, defaulting to ground. Zero orderRange grants no native order. */
export function attackProfile(user: WeaponUser, target: WeaponTarget = { domain: 'ground' }) {
  const candidates = weaponProfiles(user, target);
  const selected = candidates[0];
  if (!selected) return;
  const { range, minimumRange, rateOfFireMultiplier } = selected;
  if (candidates.some(w => w.range !== range || w.minimumRange !== minimumRange)) return;
  const damage = candidates.every(w => w.id === selected.id) ? selected.damage : undefined;
  const def = gameObject(user.typeId ?? user.kind);
  const attack = def?.attack;
  let orderRange = 0;
  let minimumOrderRange = 0;
  if (
    def &&
    attack &&
    !user.garrisoned &&
    !user.containment &&
    !user.statuses?.includes('INSIDE_GARRISON') &&
    !user.modifiers?.includes('AttributeModifier_Garrisoned') &&
    !selected.slot.upgrade
  ) {
    const alternate = selected.slot.requires?.includes('GENERIC_TOGGLE_STATE');
    const limits = alternate ? attack.alternate : attack;
    const airborne = targetInfo(target).domain === 'air';
    const limit = airborne ? limits?.air : limits?.range;
    if (limit && (airborne || !attack.airOnly)) {
      const shrunk =
        user.shrunk ||
        user.statuses?.includes('SHRUNK') ||
        user.modifiers?.some(id => gameCatalog.weaponCatalog.modifiers[id]?.statuses?.includes('SHRUNK'));
      const size = shrunk && def.control === 'vehicle' ? gameCatalog.shrinkRay.range : 1;
      // Orders may allow an approach or sortie beyond the physical reach. Match Rust's limits.
      orderRange =
        (user.veterancy === 3 ? Math.max(limit, selected.weapon.range * gameCatalog.veterancy.heroicRange) : limit) *
        size;
      minimumOrderRange = attack.airOnly ? 0 : selected.minimumRange;
    }
  }
  return { range, minimumRange, rateOfFireMultiplier, damage, orderRange, minimumOrderRange, weapons: candidates };
}
