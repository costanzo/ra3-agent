import { isDeepStrictEqual } from 'node:util';
import type { WeaponDamage } from '../../../../framework/sdk/src/weapon-catalog';
import manifest from '../../../../game-data/manifest.json';
import armors from '../../../../game-data/catalog/armors.json';
import buildings from '../../../../game-data/catalog/buildings.json';
import roster from '../../../../game-data/catalog/roster.json';
import snapshot from '../../../../game-data/catalog/unit-profiles.json';
import weapons from '../../../../game-data/catalog/weapons.json';
import chinese from '../../../../game-data/localization/zh-CN.json';
import english from '../../../../game-data/localization/en-US.json';
import notes from '../../../../game-data/localization/unit-notes.zh-CN.json';
import weaponLabels from '../../../../game-data/localization/weapon-labels.zh-CN.json';
import { route } from './project';

export const factions = {
  allies: { name: '盟军', english: 'Allies', count: snapshot.productionCounts.allies },
  soviets: { name: '苏联', english: 'Soviets', count: snapshot.productionCounts.soviets },
  empire: { name: '升阳帝国', english: 'Empire of the Rising Sun', count: snapshot.productionCounts.empire },
} as const;

export const categories = {
  infantry: '兵营单位',
  vehicle: '载具',
  naval: '舰艇',
  air: '空军',
  support: '经济与建造',
  core: '纳米核心',
  campaign: '战役单位',
  spawned: '伴生单位',
} as const;

export type Faction = keyof typeof factions;
export type Category = keyof typeof categories;

function lookup<T extends object>(table: T, key: string) {
  if (!Object.hasOwn(table, key)) throw new Error(`Missing game data for ${key}`);
  return table[key as keyof T];
}

// Group only consecutive identical payloads, including filters and upgrade conditions.
function damageSummary(parts: readonly WeaponDamage[]) {
  const groups: (WeaponDamage & { count: number })[] = [];
  for (const [index, part] of parts.entries()) {
    if (index > 0 && isDeepStrictEqual(part, parts[index - 1])) groups[groups.length - 1].count++;
    else groups.push({ ...part, count: 1 });
  }
  return groups;
}

function weaponDetails(binding: (typeof snapshot.units)[number]['weapons'][number]) {
  const stats = lookup(weapons, binding.id);
  return {
    ...binding,
    label: lookup(weaponLabels, binding.id),
    range: stats.range > 0 && stats.range < 10000 ? stats.range : null,
    minRange: stats.minRange,
    targets: stats.targets,
    clip: stats.clip,
    timings: stats.timings,
    filters: 'filters' in stats ? stats.filters : [],
    killsOwner: 'killsOwner' in stats && stats.killsOwner,
    damage: damageSummary(stats.damage as WeaponDamage[]),
  };
}

const profiles = new Map(snapshot.units.map(unit => [unit.template, unit]));
export const units = roster.map(({ template, slug, category }) => {
  const profile = profiles.get(template);
  if (!profile) throw new Error(`Missing unit profile for ${template}`);
  return {
    ...profile,
    ...lookup(notes, template),
    slug,
    category: category as Category,
    faction: profile.faction as Faction,
    name: lookup(chinese.objects, template),
    english: lookup(english.objects, template),
    forms: profile.forms.map(form => ({
      ...form,
      armors: form.armors.map(binding => ({ ...binding, ...lookup(armors, binding.id) })),
    })),
    weapons: profile.weapons.map(weaponDetails),
  };
});
export type Unit = (typeof units)[number];
export const regularCount = Object.values(factions).reduce((total, faction) => total + faction.count, 0);

const repository = 'https://github.com/electronicarts/CnC_Modding_Support';
export const sourceRoot = `${repository}/tree/${manifest.sourceRevision}/Red%20Alert%203/Xml`;
export const sourceLicense = `${repository}/blob/${manifest.sourceRevision}/LICENSE.md`;

export function sourceUrl(path: string) {
  return `${repository}/blob/${manifest.sourceRevision}/Red%20Alert%203/Xml/${path.split('/').map(encodeURIComponent).join('/')}`;
}

export function unitRoute(slug: string) {
  return route(`units/${slug}/`);
}

const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
export function number(value: number | null | undefined) {
  return value == null ? '—' : numberFormat.format(value);
}

const buildingNames = new Map(buildings.map(({ template }) => [template, lookup(chinese.objects, template)]));
const prefix = { allies: 'Allied', soviets: 'Soviet', empire: 'Japan' };

export function producerName(building: string, faction: Faction) {
  return buildingNames.get(prefix[faction] + building) ?? building;
}

export const conditions: Record<string, string> = {
  NORMAL: '常规',
  SHRINK_EFFECT: '缩小',
  SECONDARY_DAMAGE: '冻结',
  IN_SPIDER_HOLE: '掘地',
  PLAYER_UPGRADE: '技能或升级',
  AIRBORNE: '飞行',
  AIRBORNE_TARGET: '飞行形态',
  SUPERSONIC: '飞行',
  SURFACED: '上浮',
  SUBMERGED: '潜航',
  OVER_WATER: '水面',
  WATER_LOCOMOTOR_ACTIVE: '水面',
  ATTACHED: '附着',
  SPECIALABILITY_ACTIVE: '技能生效',
  SPECIAL_ABILITY_PACKING_UNPACKING_OR_USING: '技能施放中',
  SPECIAL_WEAPON_ONE: '特殊武器生效',
  GENERIC_TOGGLE_STATE: '切换状态',
  WEAPON_UPGRADED_01: '武器升级状态',
  WEAPON_UPGRADED_02: '武器升级状态',
  ADVANCED_MISSILE_PACKS: '先进导弹包',
  TRANSFORMATION_TOGGLE_STATE: '变形状态',
  TRANSPORT: '运输',
  PANIC: '受惊',
  NORMAL_UPGRADED: '强化移动',
  EXITING_PRODUCTION_STRUCTURE: '离开生产建筑',
  TAXIING: '滑行',
  ATTACKING: '攻击中',
};

export const damageTypes: Record<string, string> = {
  GUN: '枪弹',
  CANNON: '炮弹',
  FLAK: '高射火力',
  AUTO_CANNON: '自动炮',
  ROCKET: '火箭',
  PRISM: '光束',
  TESLA: '磁暴',
  SNIPER: '狙击',
  MELEE: '近战',
  TORPEDO: '鱼雷',
  EXPLOSIVE: '爆炸',
  GRENADE: '榴弹',
  IMPACT: '撞击',
  RADIATION: '辐射',
  HEALING: '治疗',
  CRUSH: '碾压',
  CONCUSSIVE: '冲击波',
  MAGIC: '特殊伤害',
  KI: '念力',
  UNRESISTABLE: '不可抵抗',
  UNDEFINED: '未分类',
  DEFAULT: '默认',
};

const attackTargets: Record<string, string> = {
  ANTI_GROUND: '地面',
  ANTI_STRUCTURE: '建筑',
  ANTI_WATER: '水面',
  ANTI_INFANTRY: '步兵',
  ANTI_VEHICLE: '载具',
  ANTI_SUBMERGED: '潜航',
  ANTI_AIRBORNE_VEHICLE: '飞行器',
  ANTI_AIRBORNE_INFANTRY: '飞行步兵',
  ANTI_PARACHUTE: '降落伞',
  ANTI_LIFTED_GROUND_UNIT: '浮空地面目标',
};

export function targetLabels(targets: string[]) {
  return [...new Set(targets.map(target => attackTargets[target] ?? target))].join('、');
}

const requirementNames: Record<string, string> = {
  Upgrade_AlliedTech2: '二级盟军许可',
  Upgrade_AlliedTech3: '三级盟军许可',
  Upgrade_JapanWarFactoryTech2: '机甲工厂二级',
  Upgrade_JapanWarFactoryTech3: '机甲工厂三级',
  Upgrade_JapanNavalYardTech2: '帝国船坞二级',
  Upgrade_JapanNavalYardTech3: '帝国船坞三级',
  Upgrade_JapanBarracksTech2: '瞬息道场二级',
  Upgrade_JapanBarracksTech3: '瞬息道场三级',
};

export function requirementLabel(requirement: { id: string; kind: string }) {
  const name = buildingNames.get(requirement.id) ?? requirementNames[requirement.id] ?? requirement.id;
  return requirement.kind === 'ForbiddenObject' ? `限造条件 · ${name}` : name;
}

// Keep the original site terminology searchable after adopting the desktop labels.
const aliases: Record<string, string> = {
  AlliedBarracks: '兵营',
  AlliedAirfield: '机场',
  AlliedTechStructure: '防卫局',
  Upgrade_AlliedTech2: '盟军高级许可',
  Upgrade_AlliedTech3: '盟军最高许可',
  SovietPowerPlantAdvanced: '超级反应堆',
  SovietNavalYard: '苏联船坞',
};

export function searchTerms(unit: Unit) {
  return [
    unit.name,
    unit.english,
    unit.ability,
    unit.description,
    unit.template,
    factions[unit.faction].name,
    ...unit.production.flatMap(({ building }) => [
      producerName(building, unit.faction),
      aliases[prefix[unit.faction] + building],
    ]),
    ...unit.forms.flatMap(form => form.requirements.flatMap(req => [requirementLabel(req), aliases[req.id]])),
  ]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase();
}

export function formName(unit: Unit, id: string) {
  if (id.endsWith('_Naval')) return '水上出厂';
  if (id.endsWith('_Ground')) return '陆地出厂';
  if (id.endsWith('_Ambush')) return '伏击形态';
  if (id.endsWith('_Special')) return '特殊形态';
  if (unit.production.some(entry => entry.form === id && entry.building === 'NavalYard')) return '水上出厂';
  return unit.forms.length > 1 ? '常规形态' : '基础数据';
}
