import { snapshotForBot } from '../../runtime/src/bot/actions';
import type { ReadyFrame } from '../../runtime/src/core/contracts';
import type { Contact, Point, Snapshot } from '../../sdk/src';
import { queryType } from '../../sdk/src/catalog';
import { createWorld } from '../../sdk/src/world';

const empty: ReadonlySet<string> = new Set();
const unassigned = { reserved: () => empty, claim: () => false, release: () => {} };

// Both inputs are downstream of readFrame. Only the explicitly visible list can supply enemy contacts.
function visible(unit: Contact) {
  return (
    !('contained' in unit && unit.contained) &&
    !('containment' in unit && unit.containment) &&
    (!('localVisibility' in unit) || unit.localVisibility === 'visible')
  );
}

export function observation(input: Snapshot | ReadyFrame) {
  const s =
    'world' in input ? snapshotForBot({ frame: input, mode: 'observe', units: unassigned }, empty, empty) : input;
  // Avoid copying the map on every tick. Bot availability, player labels and logs are never evidence.
  return createWorld({
    ...s,
    terrain: undefined,
    navigationGrid: undefined,
    observedUnits: s.observedUnits.filter(unit => unit.ownership === 'local'),
    enemies: s.enemies.filter(visible),
    buildings: s.buildings.filter(building => building.ownership === 'local'),
  });
}

// Only use fixed display names from the game's unit catalogue. Recording strings are untrusted.
const names = new Map<string, string>([
  ['peacekeeper', '维和步兵'],
  ['javelin', '标枪导弹兵'],
  ['attack_dog', '警犬'],
  ['engineer', '工程师'],
  ['riptide', '激流 ACV'],
  ['construction_yard', '建造场'],
  ['war_factory', '装甲工厂'],
  ['barracks', '训练营'],
  ['refinery', '精炼厂'],
  ['power_plant', '发电厂'],
  ['GuardianTank', '守护者坦克'],
  ['Prospector', '采矿车'],
  ['ApolloFighter', '阿波罗战斗机'],
  ['TsunamiTank', '海啸坦克'],
  ['ImperialWarrior', '帝国武士'],
  ['0x2A196E71', '采矿车'],
  ['0x75288D70', '采矿车'],
  ['0x28DA574E', '盟军基地车'],
  ['0x07B91527', '守护者坦克'],
  ['0x3C82B910', '阿波罗战斗机'],
  ['0xC3986ED4', '天狗机甲'],
  ['0x6E8C5FFF', '打击者 VX'],
  ['0x0FB02C55', '帝国武士'],
  ['0xCEB7DA1F', '海啸坦克'],
  ['0xBA8E535F', '海啸坦克'],
  ['0x12E7D7A4', '爆裂无人机'],
  ['0x7D0549DD', '坦克杀手'],
  ['0xA768E216', '忍者'],
  ['0xFF4A8B60', '矿厂核心'],
  ['0x6586A5A0', '欧米茄百合子'],
  ['0x92CDE50F', '帝国采矿车'],
  ['0xCEDA61FD', '长枪迷你潜艇'],
  ['0x1F496B6B', '防卫者核心'],
  ['0xD81C1012', '火箭天使'],
  ['0x1791E072', '迅雷运输艇'],
  ['0x20DBDFCC', '帝国工程师'],
  ['0xC6B3F8AA', '电厂核心'],
  ['0x59908E62', '鬼王机甲'],
  ['0xFC5E3314', '将军战舰'],
]);

export function label(typeId?: string | null) {
  return names.get(queryType(typeId ?? undefined) ?? '') ?? '未识别';
}

export function composition(units: readonly Contact[]) {
  const counts = new Map<string, number>();
  for (const unit of units) {
    const name = label(unit.typeId);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, n]) => name + '×' + n).join('、');
}

/** Positive world Y points up on the tactical map. Do not invent a base if several yards are present. */
export function zoneName(kind: string, ordinal: number, position: Point, yard?: Point) {
  if (kind === 'construction_yard' && yard) return '建造场';
  const mine = kind === 'refinery' && ['一矿', '二矿', '三矿', '四矿'][ordinal - 1];
  const name = !ordinal ? label(kind) : mine ? mine + '精炼厂' : ordinal + ' 号' + label(kind);
  if (!yard) return name;
  const dx = position.x - yard.x,
    dy = position.y - yard.y;
  if (Math.hypot(dx, dy) < 1) return name;
  const index = (Math.round((Math.atan2(dy, dx) * 4) / Math.PI) + 8) % 8;
  const direction = ['右', '右上', '上', '左上', '左', '左下', '下', '右下'][index];
  return name + '（建造场' + direction + '方）';
}
