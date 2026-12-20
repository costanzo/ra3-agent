import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapLabel, matchesMap } from './map-label';

test('无限岛显示中英文名，保留原始地图编号供核对', () => {
  assert.deepEqual(mapLabel('map_mp_2_rao1'), {
    name: '无限岛',
    english: 'Infinity Isle',
    title: '无限岛 · Infinity Isle · map_mp_2_rao1',
  });
  assert.equal(mapLabel('MAP:MAP_MP_2_RAO1').name, '无限岛');
  assert.equal(mapLabel('Map_MP_2_Rao1.map').english, 'Infinity Isle');
});

test('完整编号区分人数、扩展包和连字符，不用相似前缀猜测地图', () => {
  assert.equal(mapLabel('map_mp_2_feasel2').english, 'Canals of Carnage');
  assert.equal(mapLabel('map_mp_2_feasel2_ep1').english, 'Island Arena');
  assert.equal(mapLabel('map_mp_4_feasel2').english, 'Rock Ridge');
  assert.equal(mapLabel('map_mp_4_feasel5').english, 'Battlebase Octopon');
  assert.equal(mapLabel('map_mp_4_feasel6').english, 'Pool Party');
  assert.equal(mapLabel('map_mp_2_ssmith1-redux').english, 'Turtle Village');
  assert.equal(mapLabel('map_mp_2_rao10').english, '');
});

test('历史记录支持中文、英文与原始编号检索，保留演示和自定义名称', () => {
  for (const q of ['无限', ' infinity ISLE ', 'MP_2_RAO1']) assert.ok(matchesMap('map_mp_2_rao1', q));
  assert.equal(matchesMap('map_mp_2_rao1', 'Pool'), false);
  for (const name of ['演示地图', '对局地图', '我的地图 v2', 'Map_Alpha']) assert.equal(mapLabel(name).name, name);
  assert.equal(mapLabel('map_mp_4_New_Harbor.map').name, 'New Harbor（4 人）');
});
