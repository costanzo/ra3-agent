import { englishObject } from '../../runtime/src/game-english';
import { snapshotForBot } from '../../runtime/src/bot/actions';
import type { ReadyFrame } from '../../runtime/src/core/contracts';
import type { Contact, Point, Snapshot } from '../../sdk/src';
import { gameObject, queryType } from '../../sdk/src/catalog';
import { createWorld } from '../../sdk/src/world';

// Both inputs are downstream of readFrame. Only the explicitly visible list can supply enemy contacts.
function visible(unit: Contact) {
  return (
    !('contained' in unit && unit.contained) &&
    !('containment' in unit && unit.containment) &&
    (!('localVisibility' in unit) || unit.localVisibility === 'visible')
  );
}

export function observation(input: Snapshot | ReadyFrame) {
  const s = 'world' in input ? snapshotForBot({ frame: input, mode: 'observe' }) : input;
  // Avoid copying the map on every tick. Bot availability, player labels and logs are never evidence.
  const enemies = s.enemies.filter(visible);
  return createWorld({
    ...s,
    terrain: undefined,
    observedUnits: [
      ...s.observedUnits.filter(unit => unit.ownership === 'local'),
      ...enemies.map(unit => ({ ...unit, ownership: 'enemy' as const, contained: false })),
    ],
    enemies,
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
]);

export function label(typeId?: string | null) {
  return (
    names.get(queryType(typeId ?? undefined) ?? '') ??
    names.get(typeId ?? '') ??
    gameObject(typeId ?? undefined)?.name ??
    '未识别'
  );
}

const englishNames = new Map(
  Object.entries({
    peacekeeper: 'Peacekeeper',
    javelin: 'Javelin Soldier',
    attack_dog: 'Attack Dog',
    engineer: 'Engineer',
    riptide: 'Riptide ACV',
    construction_yard: 'Construction Yard',
    war_factory: 'War Factory',
    barracks: 'Barracks',
    refinery: 'Ore Refinery',
    power_plant: 'Power Plant',
    GuardianTank: 'Guardian Tank',
    Prospector: 'Prospector',
    ApolloFighter: 'Apollo Fighter',
    TsunamiTank: 'Tsunami Tank',
    ImperialWarrior: 'Imperial Warrior',
  }),
);
export function englishLabel(typeId?: string | null) {
  return (
    englishObject(typeId ?? undefined) ??
    englishNames.get(queryType(typeId ?? undefined) ?? '') ??
    englishNames.get(typeId ?? '') ??
    'Unknown'
  );
}
export function composition(units: readonly Pick<Contact, 'typeId'>[], english = false) {
  const counts = new Map<string, number>();
  for (const unit of units) {
    const name = english ? englishLabel(unit.typeId) : label(unit.typeId);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, n]) => name + '×' + n).join(english ? ', ' : '、');
}

/** Positive world Y points up on the tactical map. Do not invent a base if several yards are present. */
export function zoneName(kind: string, ordinal: number, position: Point, yard?: Point, english = false) {
  if (kind === 'construction_yard' && yard) return english ? 'Construction Yard' : '建造场';
  const mine = kind === 'refinery' && ['一矿', '二矿', '三矿', '四矿'][ordinal - 1];
  const name = english
    ? englishLabel(kind) + (ordinal ? ' ' + ordinal : '')
    : !ordinal
      ? label(kind)
      : mine
        ? mine + '精炼厂'
        : ordinal + ' 号' + label(kind);
  if (!yard) return name;
  const dx = position.x - yard.x,
    dy = position.y - yard.y;
  if (Math.hypot(dx, dy) < 1) return name;
  const index = (Math.round((Math.atan2(dy, dx) * 4) / Math.PI) + 8) % 8;
  if (english) return name + ' (' + ['E', 'NE', 'N', 'NW', 'W', 'SW', 'S', 'SE'][index] + ' of Construction Yard)';
  const direction = ['右', '右上', '上', '左上', '左', '左下', '下', '右下'][index];
  return name + '（建造场' + direction + '方）';
}
