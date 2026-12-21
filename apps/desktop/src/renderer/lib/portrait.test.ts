import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import buildings from '../../../assets/building-portrait-map.json';
import templates from '../../../assets/portrait-templates.json';
import units from '../../../assets/unit-portrait-map.json';
import { portraitName } from './portrait';

test('原版头像齐全，每张只存一份，纳米核心和建筑共用建筑目录', () => {
  const buildingFiles = readdirSync('assets/building-portraits');
  const files = [...buildingFiles, ...readdirSync('assets/unit-portraits')].filter(file =>
    /^Portrait_\w+\.png$/.test(file),
  );
  assert.equal(files.length, 215);
  assert.deepEqual(
    files.sort(),
    Object.keys(templates)
      .map(name => name + '.png')
      .sort(),
  );
  for (const name of new Set(Object.values(buildings))) assert.ok(buildingFiles.includes(name + '.png'), name);
  for (const name of new Set(Object.values(units))) assert.ok(files.includes(name + '.png'), name);
  const shared = [...new Set(Object.values(units))].filter(name => Object.values(buildings).includes(name));
  assert.equal(shared.length, 10);
  for (const name of shared) {
    assert.match(name, /^Portrait_Japan/);
    assert.ok(
      Object.values(templates[name as keyof typeof templates]).some(id => id.endsWith('Egg')),
      name,
    );
  }
});

test('启动器单位、建筑、生产目录及游戏模板均能找到对应头像', () => {
  for (const catalog of ['units', 'buildings', 'production']) {
    const source = readFileSync(`../launcher/game/src/catalogs/${catalog}.rs`, 'utf8').split('#[cfg(test)]')[0];
    const ids = catalog === 'production' ? /(?:unit|structure)\((0x[\dA-F]{8})/g : /(0x[\dA-F]{8})/g;
    const matches = Array.from(source.matchAll(ids));
    assert.ok(matches.length, catalog);
    for (const [, id] of matches) assert.ok(Object.hasOwn(templates, portraitName(id) ?? ''), id);
  }
  for (const [name, entries] of Object.entries(templates)) {
    for (const [id, template] of Object.entries(entries)) {
      assert.equal(portraitName(id), name, id);
      assert.equal(portraitName(template), name, template);
    }
  }
  assert.equal(portraitName('AttackDog'), 'Portrait_AlliedScoutInfantry');
  assert.equal(portraitName('ImperialWarrior'), 'Portrait_JapanAntiInfantryInfantry');
  assert.equal(portraitName('JapanCommandHQ'), 'Portrait_JapanCommandHQ');
  assert.equal(portraitName('0x04f32965'), portraitName('JapanBarracksEgg'));
  assert.equal(portraitName('UnknownTemplate'), undefined);
});

test('天狗、打击者 VX 和海翼按形态切图，未知形态使用生产头像', () => {
  assert.equal(portraitName('MechaTengu', '战机形态'), 'Portrait_JapanAntiInfantryVehicle_jet');
  assert.equal(portraitName('0xC3986ED4', '机甲形态'), 'Portrait_JapanAntiInfantryVehicle_mecha');
  assert.equal(portraitName('0x6E8C5FFF', '直升机形态'), 'Portrait_JapanAntiAirVehicleTech1_heli');
  assert.equal(portraitName('JapanAntiAirVehicleTech1'), 'Portrait_JapanAntiAirVehicleTech1_walker');
  assert.equal(portraitName('0xB142DEC6', '天翼形态'), 'Portrait_JapanAntiShipAircraft_air');
  assert.equal(portraitName('JapanAntiAirShip', null), 'Portrait_JapanAntiShipAircraft_sea');
});
