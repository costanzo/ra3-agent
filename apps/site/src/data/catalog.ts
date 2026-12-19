import snapshot from './units.json';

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
export type Unit = (typeof snapshot.units)[number] & { faction: Faction; category: Category };

export const units = snapshot.units as Unit[];
export const regularCount = Object.values(factions).reduce((total, faction) => total + faction.count, 0);

const repository = 'https://github.com/electronicarts/CnC_Modding_Support';
export const sourceRoot = `${repository}/tree/${snapshot.sourceRevision}/Red%20Alert%203/Xml`;
export const sourceLicense = `${repository}/blob/${snapshot.sourceRevision}/LICENSE.md`;

export function sourceUrl(path: string) {
  return `${repository}/blob/${snapshot.sourceRevision}/Red%20Alert%203/Xml/${path.split('/').map(encodeURIComponent).join('/')}`;
}

export const github = 'https://github.com/costanzo/ra3-agent';
export const base = import.meta.env.BASE_URL.replace(/\/$/, '');

export function route(path = '') {
  return `${base}/${path}`;
}

export function unitRoute(slug: string) {
  return route(`units/${slug}/`);
}

const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
export function number(value: number | null | undefined) {
  return value == null ? '—' : numberFormat.format(value);
}

export const producerNames = {
  Barracks: { allies: '兵营', soviets: '兵营', empire: '瞬息道场' },
  WarFactory: { allies: '装甲工厂', soviets: '战争工厂', empire: '机甲工厂' },
  NavalYard: { allies: '船坞', soviets: '船坞', empire: '帝国船坞' },
  Airfield: { allies: '机场', soviets: '机场', empire: '机场' },
  ConstructionYard: { allies: '建造场', soviets: '建造场', empire: '帝国建造场' },
} as const;

export function producerName(building: string, faction: Faction) {
  return producerNames[building as keyof typeof producerNames]?.[faction] ?? building;
}

export const conditions: Record<string, string> = {
  NORMAL: '常规',
  AIRBORNE: '飞行',
  AIRBORNE_TARGET: '飞行形态',
  SUPERSONIC: '飞行',
  SURFACED: '上浮',
  SUBMERGED: '潜航',
  OVER_WATER: '水面',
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
  DEFAULT: '默认',
};

const attackTargets: Record<string, string> = {
  ANTI_GROUND: '地面',
  ANTI_STRUCTURE: '建筑',
  ANTI_WATER: '水面',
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
  Upgrade_AlliedTech2: '盟军高级许可',
  Upgrade_AlliedTech3: '盟军最高许可',
  AlliedTechStructure: '防卫局',
  SovietSuperPowerPlant: '超级反应堆',
  SovietTechStructure: '作战实验室',
  SovietPowerPlantAdvanced: '超级反应堆',
  SovietNavalYard: '苏联船坞',
  SovietWarFactory: '战争工厂',
  JapanPowerPlant: '瞬息发电机',
  JapanTechStructure: '纳米科技主机',
  JapanConstructionYard: '帝国建造场',
  JapanBarracks: '瞬息道场',
  JapanRefinery: '矿石精炼厂',
  JapanWarFactory: '机甲工厂',
  JapanNavalYard: '帝国船坞',
  Upgrade_JapanWarFactoryTech2: '机甲工厂二级',
  Upgrade_JapanWarFactoryTech3: '机甲工厂三级',
  Upgrade_JapanNavalYardTech2: '帝国船坞二级',
  Upgrade_JapanNavalYardTech3: '帝国船坞三级',
  Upgrade_JapanBarracksTech2: '瞬息道场二级',
  Upgrade_JapanBarracksTech3: '瞬息道场三级',
};

export function requirementLabel(requirement: { id: string; kind: string }) {
  const name = requirementNames[requirement.id] ?? requirement.id;
  return requirement.kind === 'ForbiddenObject' ? `限造条件 · ${name}` : name;
}

export function formName(unit: Unit, id: string) {
  if (id.endsWith('_Naval')) return '水上出厂';
  if (id.endsWith('_Ground')) return '陆地出厂';
  if (id.endsWith('_Ambush')) return '伏击形态';
  if (id.endsWith('_Special')) return '特殊形态';
  if (unit.production.some(entry => entry.form === id && entry.building === 'NavalYard')) return '水上出厂';
  return unit.forms.length > 1 ? '常规形态' : '基础数据';
}
