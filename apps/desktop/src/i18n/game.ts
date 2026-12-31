import squadNames from './squads.json';
import unitNames from '../main/unit-name-pools.json';
import { normalizeCallsign } from '../main/roster-names';
import type { NamedUnit } from '../unit-roster';
import { gameCatalog, unitProfile } from '../../../../framework/sdk/src/catalog';
import { englishObject, englishProtocol, gameTerms } from '@runtime/game-english';
import { i18n, locale, tr, type MessageKey } from './index';
import { botLabel } from '../bot-label';
import type { LocalBot } from '../bot-api';

const english = new Map<string, string>(Object.entries(gameTerms));
for (const obj of gameCatalog.objects) {
  const name = englishObject(obj.id);
  if (name) english.set(obj.name, name);
}
for (const protocol of gameCatalog.protocols) {
  const name = englishProtocol(protocol.id);
  if (name) english.set(protocol.name, name);
}
for (const entry of gameCatalog.units) english.set(entry.name, entry.english);
for (const [name, value] of Object.entries({
  战机形态: 'Jet mode',
  直升机形态: 'Helicopter mode',
  天翼形态: 'Sky-Wing mode',
  机甲形态: 'Mecha mode',
  海翼形态: 'Sea-Wing mode',
  步行形态: 'Walker mode',
  建造场: 'Construction Yard',
  电厂: 'Power Plant',
  发电厂: 'Power Plant',
  精炼厂: 'Ore Refinery',
  矿石精炼厂: 'Ore Refinery',
  训练营: 'Boot Camp',
  兵营: 'Barracks',
  船坞: 'Seaport',
  工程师: 'Engineer',
  机场: 'Airfield',
  前哨站: 'Outpost',
  采矿车: 'Ore Collector',
  未知: 'Unknown',
  普通: 'Normal',
  正常: 'Normal',
  主模式: 'Primary',
  副模式: 'Secondary',
  自动: 'Auto',
  警戒: 'Guard',
  攻击: 'Attack',
  移动: 'Move',
  停止: 'Stop',
  盟军: 'Allies',
  苏联: 'Soviets',
  旭日帝国: 'Empire',
  步兵: 'Infantry',
  火炮: 'Cannon',
  机枪: 'Machine gun',
}))
  english.set(name, value);

// Only translate game-owned names. Never translate arbitrary bot metadata or file paths.
export function gameName(name: string, typeId?: string) {
  return locale() === 'en-US' ? englishGameName(name, typeId) : name;
}
export function englishGameName(name: string, typeId?: string) {
  return englishObject(typeId) ?? english.get(name) ?? unitProfile(name)?.english ?? name;
}

export function exampleText(id: string, field: 'name' | 'description' | 'tags', original: string) {
  const key = 'example.' + id + '.' + field;
  return i18n.exists(key) ? tr(key as MessageKey) : original;
}

export function botName(bot: LocalBot) {
  if (bot.kind !== 'example') return botLabel(bot);
  const name = exampleText(bot.id, 'name', bot.metadata?.name ?? bot.name);
  return bot.metadata ? name + ' v' + bot.metadata.version : name;
}

export function historyBot(value: string, examples: readonly LocalBot[]) {
  if (value === '手动对局') return tr('common.manualPlay');
  const example = examples.find(bot => bot.kind === 'example' && botLabel(bot) === value);
  return example ? botName(example) : value;
}

const teams = new Map(Object.entries(squadNames));
const people = new Map(Object.values(unitNames).flatMap(names => Object.entries(names)));

export function callsign(name: string) {
  return locale() === 'en-US' ? englishCallsign(name) : name;
}
export function englishCallsign(name: string) {
  const match = name.match(/^(.+?)([零一二三四五六七八九十百千0-9]+)(队|号)$/u);
  if (!match) return people.get(name) ?? name;
  const [, base, digits, suffix] = match;
  const alias = (suffix === '队' ? teams : people).get(base);
  return alias ? alias + ' ' + normalizeCallsign(digits + suffix).slice(0, -1) : name;
}
export function unitDisplay(unit: Pick<NamedUnit, 'typeName' | 'name'>) {
  return callsign(unit.name) + ' · ' + gameName(unit.typeName);
}
