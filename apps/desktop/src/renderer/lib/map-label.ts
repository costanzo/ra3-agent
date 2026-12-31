import { tr, locale } from '../../i18n';
// Multiplayer MAP: labels from Steam TUC 1.12 gamestrings.csf.
// Chinese names are UI translations. Keep the English names for players using the game menu.
const multiplayer = new Map<string, [string, string]>([
  ['map_mp_2_black1b', ['神庙高地', 'Temple Prime']],
  ['map_mp_2_feasel1', ['卡巴纳共和国', 'Cabana Republic']],
  ['map_mp_2_feasel2', ['血腥运河', 'Canals of Carnage']],
  ['map_mp_2_feasel3', ['秘密神社', 'Secret Shrine']],
  ['map_mp_2_feasel4', ['贝塔战斗基地', 'Battlebase Beta']],
  ['map_mp_2_feasel5', ['雪犁', 'Snow Plow']],
  ['map_mp_2_feasel6', ['工业区', 'Industrial Strength']],
  ['map_mp_2_feasel7', ['不期而遇', 'Casual Encounter']],
  ['map_mp_2_feasel8', ['火岛', 'Fire Island']],
  ['map_mp_2_feasel11_ep1', ['春潮', 'Spring Fever']],
  ['map_mp_2_feasel13_ep1', ['天启山', 'Apocalypse Mountain']],
  ['map_mp_2_feasel2_ep1', ['海岛竞技场', 'Island Arena']],
  ['map_mp_2_feasel3_ep1', ['惨痛教训', 'Hard Lesson']],
  ['map_mp_2_feasel4_ep1', ['寂静岭', 'Soundless Hill']],
  ['map_mp_2_feasel5_ep1', ['鬼王之怒', 'Pure Oniage']],
  ['map_mp_2_feasel6_ep1', ['绞肉峡谷', 'Grinder Gulch']],
  ['map_mp_2_rao1', ['无限岛', 'Infinity Isle']],
  ['map_mp_2_schafeamon1_ep1', ['杀戮海湾', 'Killington Cove']],
  ['map_mp_2_ssmith1-redux', ['海龟村', 'Turtle Village']],
  ['map_mp_3_feasel1', ['维修湾', 'Repair Bay']],
  ['map_mp_3_feasel2', ['混沌火山口', 'Caldera of Chaos']],
  ['map_mp_3_feasel3', ['隐秘要塞', 'Hidden Fortress']],
  ['map_mp_3_feasel4', ['火山爆发', 'Pyroclasm']],
  ['map_mp_3_feasel1_360', ['维修湾', 'Repair Bay']],
  ['map_mp_3_feasel1_ep1', ['海岛之城', 'Islandgrad']],
  ['map_mp_3_feasel2_ep1', ['沸腾河', 'Fried River']],
  ['map_mp_4_black_xslice', ['敌意旅馆', 'Hostile Hostel']],
  ['map_mp_4_feasel1', ['回旋之地', 'Roundhouse Redux']],
  ['map_mp_4_feasel2', ['岩石山脊', 'Rock Ridge']],
  ['map_mp_4_feasel3', ['疯狂礁石', 'Reef Madness']],
  ['map_mp_4_feasel4', ['最后的度假村', 'Last Resort']],
  ['map_mp_4_feasel5', ['章鱼战斗基地', 'Battlebase Octopon']],
  ['map_mp_4_feasel6', ['泳池派对', 'Pool Party']],
  ['map_mp_4_feasel7', ['火焰之环', 'Ring of Fire']],
  ['map_mp_4_feasel1_ep1', ['闪电归来', "Blitzen's Back"]],
  ['map_mp_4_feasel10_ep1', ['将军小巷', "Shogun's Alley"]],
  ['map_mp_4_feasel11_ep1', ['巨熊城堡', 'Bear Zamok']],
  ['map_mp_4_feasel12_ep1', ['刺客之路', "Assassin's Road"]],
  ['map_mp_4_feasel14_ep1', ['六角战斗基地', 'Battlebase Hexis']],
  ['map_mp_4_feasel15_ep1', ['坚守要塞', 'Holdout Keep']],
  ['map_mp_4_feasel2_ep1', ['浮油', 'Oil Slick']],
  ['map_mp_4_feasel3_ep1', ['弗洛拉松盆地', 'Florazon Basin']],
  ['map_mp_4_feasel4_ep1', ['四方战斗基地', 'Battlebase Quartus']],
  ['map_mp_4_feasel5_ep1', ['荣誉之约', 'Honor Bound']],
  ['map_mp_4_feasel6_ep1', ['战壕战', 'Trench Warfare']],
  ['map_mp_4_feasel7_ep1', ['丛林潜猎', 'Jungle Stalkers']],
  ['map_mp_4_ssmith2-remix', ['死亡水域', 'Death Aquatic']],
  ['map_mp_4_stewart_1', ['冰原对决', 'Cold Showdown']],
  ['map_mp_5_feasel1', ['怪兽湖', 'Loch Mess']],
  ['map_mp_5_feasel2', ['杀戮高地', 'Murder Mesa']],
  ['map_mp_5_feasel3', ['大竞技场', 'Circus Maximus']],
  ['map_mp_6_feasel1', ['焦土乐园', 'Burnt-Out Paradise']],
  ['map_mp_6_feasel2', ['危险水域', 'Swimming Hazard']],
  ['map_mp_6_feasel3', ['零下时刻', 'Sub-Zero Hour']],
  ['map_mp_6_feasel4', ['岩浆末日', 'Magmageddon']],
  ['map_mp_6_feasel4_360', ['岩浆末日', 'Magmageddon']],
  ['map_mp_6_ssmith2', ['卡维利', 'Carville']],
  ['map_mp_promo_feasel1', ['迷途草原', 'Wrong Steppe']],
  ['map_mp_promo_feasel2', ['码头危机', 'Pier Pressure']],
  ['map_mp_promo_feasel4', ['清算时代', 'Age of Wreckoning']],
  ['map_mp_promo_feasel5', ['深水区', 'Deep End']],
  ['map_mp_promo_feasel6', ['玄武', 'Black Tortoise']],
  ['map_mp_promo_feasel7', ['霓虹危机', 'Neon Crisis']],
  ['map_mp_promo_feasel1_360', ['迷途草原', 'Wrong Steppe']],
  ['map_mp_promo_feasel2_360', ['码头危机', 'Pier Pressure']],
  ['map_mp_promo_feasel3_360', ['无畏舰巷', 'Dreadnought Alley']],
  ['map_mp_promo_feasel3a', ['无畏舰巷', 'Dreadnought Alley']],
  ['map_mp_promo_feasel3b', ['无畏舰航道', 'Dreadnought Lane']],
  ['map_mp_promo_feasel5_360', ['深水区', 'Deep End']],
  ['map_mp_promo_feasel7_360', ['霓虹危机', 'Neon Crisis']],
]);

export function mapLabel(raw: string) {
  const id = raw
    .trim()
    .replace(/^map:/i, '')
    .replace(/\.map$/i, '');
  const entry = multiplayer.get(id.toLowerCase());
  if (entry) return { name: entry[0], english: entry[1], title: [entry[0], entry[1], raw].join(' · ') };
  // A custom map can have its own display name. Only humanize the engine's numbered format.
  const match = /^map_mp_(\d+)_(.+)$/i.exec(id);
  const name = match
    ? tr('map.customName', { name: match[2].replace(/_/g, ' '), players: match[1] })
    : raw === '对局地图'
      ? tr('common.matchMap')
      : raw === '演示地图'
        ? tr('setup.demoMap')
        : raw;
  return { name, english: '', title: raw };
}

export function displayMap(value: string) {
  const { name, english } = mapLabel(value);
  return locale() === 'en-US' && english ? english : name;
}
export function matchesMap(raw: string, query: string) {
  const { name, english } = mapLabel(raw);
  return [name, english, raw].some(value => value.toLowerCase().includes(query.trim().toLowerCase()));
}
