import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  attackProfile,
  attackReason,
  gameCatalog,
  weaponLoadout,
  weaponProfiles,
  type WeaponDefinition,
} from '@ra3-agent/sdk';

const vehicle = { targetKind: 'vehicle' } as const;
const air = { targetKind: 'vehicle', airborne: true } as const;
const building = { targetKind: 'building' } as const;

function ids(...args: Parameters<typeof weaponProfiles>) {
  return weaponProfiles(...args)
    .map(w => w.id)
    .sort();
}

test('Guardian observation and explicit mode previews select exactly one weapon before applying modifiers', () => {
  const tank = { typeId: '0x07B91527', weaponMode: '目标指示器', veterancy: 3, shrunk: true } as const;
  const [beam] = weaponProfiles(tank, building);
  assert.equal(beam.id, 'AlliedAntiVehicleVehicleTech1TargetPainter');
  assert.equal(beam.range, 187.5);
  assert.equal(beam.rateOfFireMultiplier, 2.2);
  assert.deepEqual(beam.appliedModifiers, ['AttributeMod_TargetPainted']);
  const boosted = weaponProfiles({ ...tank, upgrades: ['Upgrade_AlliedHighTechnology'] })[0];
  assert.deepEqual(boosted.appliedModifiers, ['AttributeMod_TargetPainted_HighTechnology']);
  assert.equal(gameCatalog.weaponCatalog.modifiers[boosted.appliedModifiers[0]].armor, 2);
  assert.deepEqual(ids(tank, air), []);
  const gun = weaponProfiles({ ...tank, alternateMode: false }, vehicle);
  assert.deepEqual(
    gun.map(w => [w.id, w.range, w.damage]),
    [['AlliedAntiVehicleVehicleTech1Cannon', 93.75, 18.75]],
  );
});

test('the production roster and all resolved aliases share immutable loadouts without granting orders', () => {
  const { objects, weaponCatalog } = gameCatalog;
  const units = objects.filter(o => o.category === 'unit');
  assert.equal(units.length, 84);
  assert.equal(units.filter(o => o.attack).length, 9);
  const produced = new Set(objects.flatMap(o => o.products ?? []));
  assert.equal(units.filter(o => produced.has(o.id)).length, 81);
  for (const obj of objects) {
    const entry = weaponLoadout(obj.id);
    if (!entry) {
      assert.ok(weaponCatalog.unmapped.includes(obj.template) && obj.category === 'building' && !produced.has(obj.id));
      continue;
    }
    assert.equal(entry, weaponLoadout(obj.template));
    assert.ok(Object.isFrozen(entry.slots));
    for (const variant of obj.variants ?? []) assert.equal(weaponLoadout(variant), entry);
    if (!obj.attack) {
      for (const target of [vehicle, air, building])
        assert.equal(attackProfile({ typeId: obj.id }, target)?.orderRange ?? 0, 0);
    }
  }
  assert.equal(weaponLoadout('toString'), undefined);
  assert.equal(weaponLoadout('AlliedEngineer')!.slots.length, 0);
  assert.equal(weaponLoadout('SovietBunker')!.garrison, 5);
  assert.equal(weaponLoadout('SovietAntiInfantryVehicle')!.slots.length, 3);
  assert.ok(weaponLoadout('AlliedAttackDrone')!.slots.length);
  assert.equal(weaponLoadout('CAMP_AlliedBomberAircraft_Infantry_1')!.slots.length, 0);
  assert.ok(weaponLoadout('AlliedSuperWeaponAdvanced')!.effects?.some(s => s.role === 'ability'));
  assert.deepEqual(ids({ typeId: 'AlliedSuperWeaponAdvanced' }), []);
});

test('XML per-effect restrictions follow a projectile to its warhead', () => {
  const dog = { kind: 'attack_dog' };
  const infantry = { targetKind: 'infantry', typeId: '0x139CBC97' } as const;
  assert.equal(attackProfile(dog, infantry)?.range, 30);
  assert.deepEqual(ids(dog, { ...infantry, weaponMode: '盾牌' }), []);
  assert.deepEqual(ids(dog, { typeId: 'JapanAntiVehicleInfantry', weaponMode: '掘地' }), []);
  assert.deepEqual(ids(dog, { typeId: 'JapanMiner' }), []);
  assert.deepEqual(ids({ typeId: 'SovietCommandoTech1' }, infantry), ['SovietCommandoSniperRifle']);
  assert.deepEqual(ids({ typeId: 'SovietCommandoTech1' }, vehicle), ['SovietCommandoCallBombingRun']);
  assert.equal(attackProfile({ typeId: 'SovietCommandoTech1' }, vehicle)?.damage, undefined);
  assert.equal(weaponProfiles({ typeId: 'JapanAntiVehicleVehicleTech3', weaponMode: '冲撞' }, vehicle)[0].damage, 500);
});

test('each native order uses the matching EA reach, minimum and warhead in both modes', () => {
  for (const { id, attack } of gameCatalog.objects) {
    if (!attack) continue;
    for (const alternateMode of [false, true]) {
      if (alternateMode && attack.alternate === undefined) continue;
      const limits: WeaponDefinition | null | undefined = alternateMode ? attack.alternate : attack;
      for (const airborne of [false, true]) {
        const target = { airborne };
        const unit = { typeId: id, alternateMode };
        const normal = attackProfile(unit, target);
        if (!limits || (airborne ? limits.air === null : attack.airOnly)) {
          assert.equal(normal, undefined, id);
          continue;
        }
        const limit: number = airborne ? limits.air! : limits.range;
        const base: number = (airborne ? limits.weaponAir : limits.weaponRange) ?? limit;
        const damage = (airborne ? limits.airDamage : undefined) ?? limits.damage;
        assert.equal(normal?.range, base, id);
        assert.equal(normal?.minimumRange, limits.minimumRange ?? 0, id);
        assert.equal(normal?.orderRange, limit, id);
        if (damage !== undefined) assert.equal(normal?.damage, damage, id);
        const promoted = attackProfile({ ...unit, veterancy: 3 }, target);
        assert.equal(promoted?.orderRange, Math.max(limit, base * gameCatalog.veterancy.heroicRange), id);
      }
    }
  }
});

test('known containment, disabling modifiers and status previews do not authorize attacks', () => {
  const garrison = { kind: 'javelin', containment: 'garrisoned', noAttack: false } as const;
  assert.equal(attackProfile(garrison)?.range, 306.25);
  assert.equal(attackProfile(garrison)?.orderRange, 0);
  assert.deepEqual(ids({ ...garrison, noAttack: true }), []);
  assert.deepEqual(ids({ kind: 'guardian', modifiers: ['AttributeMod_WeaponScrambler'] }), []);
  assert.equal(attackProfile({ kind: 'guardian', statuses: ['SHRUNK'] })?.orderRange, 75);
  assert.equal(attackProfile({ kind: 'ifv', weaponMode: '狙击' })?.orderRange, 0);
  assert.equal(
    attackReason(
      { typeId: 'JapanAntiVehicleVehicleTech1', directAttack: true, position: { x: 0, y: 0 } },
      { ...vehicle, health: { current: 1, max: 1 }, position: { x: 0, y: 0 } },
    ),
    'direct_attack_unsupported',
  );
});

test('heroic Mirage and Apocalypse tanks replace the weapon or warhead before applying rank bonuses', () => {
  for (const [typeId, normal, heroic, range, damage, heroicDamage] of [
    [
      'AlliedAntiVehicleVehicleTech3',
      'AlliedAntiVehicleVehicleTech3PrismCannon',
      'AlliedAntiVehicleVehicleTech3PrismCannon_Veteran',
      125,
      200,
      250,
    ],
    [
      'SovietAntiVehicleVehicleTech3',
      'SovietAntiVehicleVehicleTech3Cannon',
      'SovietAntiVehicleVehicleTech3Cannon_Veteran',
      150,
      100,
      125,
    ],
  ] as const) {
    const stats = (veterancy: 0 | 1 | 2 | 3) =>
      weaponProfiles({ typeId, veterancy }, vehicle).map(w => [w.id, w.range, w.damage]);
    assert.deepEqual(stats(0), [[normal, range, damage]]);
    assert.deepEqual(stats(1), [[normal, range, damage * 1.25]]);
    assert.deepEqual(stats(2), stats(1));
    assert.deepEqual(stats(3), [[heroic, 187.5, heroicDamage * 1.25]]);
  }
});

test('garrisons extend ground reach and exclude the incompatible dedicated anti-air launchers', () => {
  for (const typeId of ['AlliedAntiVehicleInfantry', 'SovietAntiVehicleInfantry']) {
    assert.equal(weaponProfiles({ typeId }, air)[0].range, 300);
    const garrison = { typeId, garrisoned: true };
    assert.deepEqual(ids(garrison, air), []);
    assert.equal(weaponProfiles(garrison, vehicle)[0].range, 306.25);
  }
  const locked = { typeId: 'AlliedAntiVehicleInfantry', weaponMode: '激光锁定' };
  for (const target of [air, building]) {
    assert.deepEqual(
      weaponProfiles(locked, target).map(w => [w.minimumRange, w.range, w.damage]),
      [[50, 250, 40]],
    );
  }
});

test('the Hammer cannon and captured weapon share a mode opposite to the leech beam', () => {
  const tank = { typeId: 'SovietAntiVehicleVehicleTech1', weaponMode: '主炮' };
  assert.deepEqual(ids(tank), ['SovietAntiVehicleVehicleTech1CannonWeapon']);
  const captured = { ...tank, upgrades: ['Leech_V4RocketUpgrade'] };
  assert.deepEqual(ids(captured, vehicle), ['Leech_V4Rocket', 'SovietAntiVehicleVehicleTech1CannonWeapon']);
  assert.equal(attackProfile(captured, vehicle), undefined);
  const draining = { ...captured, weaponMode: '吸血光束' };
  assert.deepEqual(ids(draining, vehicle), ['SovietAntiVehicleVehicleTech1LeechBeamWeapon']);
  assert.equal(attackProfile(draining, vehicle)?.range, 300);
  assert.equal(attackProfile(draining, vehicle)?.orderRange, 0);
});

test('Soviet mode changes distinguish minimum range, lost anti-air capability and faster reloads', () => {
  const conscript = { typeId: 'SovietAntiInfantryInfantry', weaponMode: '燃烧瓶' };
  assert.deepEqual(
    weaponProfiles(conscript, building).map(w => [w.minimumRange, w.range]),
    [[60, 200]],
  );
  const mine = { typeId: 'SovietAntiVehicleInfantry', weaponMode: '磁性地雷' };
  assert.equal(attackProfile(mine, vehicle)?.range, 20);
  assert.equal(attackProfile(mine, air), undefined);
  const salvo = { typeId: 'SovietAntiStructureShip', weaponMode: '快速发射' };
  assert.deepEqual(
    weaponProfiles(salvo).map(w => [w.minimumRange, w.range, w.rateOfFireMultiplier]),
    [[200, 750, 3]],
  );
});

test('Japanese transformation modes change both reach and eligible target domains', () => {
  for (const [typeId, groundMode, groundRange, airMode, airRange] of [
    ['JapanAntiInfantryVehicle', '机甲形态', 150, '战机形态', 200],
    ['JapanAntiAirVehicleTech1', '直升机形态', 150, '防空形态', 300],
    ['JapanAntiAirShip', '天翼形态', 200, '海翼形态', 300],
    ['JapanBaseDefense', '对地', 300, '防空', 300],
  ] as const) {
    const ground = { typeId, weaponMode: groundMode };
    const antiAir = { typeId, weaponMode: airMode };
    assert.equal(attackProfile(ground, vehicle)?.range, groundRange, typeId);
    assert.equal(attackProfile(ground, air), undefined, typeId);
    assert.equal(attackProfile(antiAir, vehicle), undefined, typeId);
    assert.equal(attackProfile(antiAir, { targetKind: 'aircraft' })?.range, airRange, typeId);
  }
  const vx = { typeId: 'JapanAntiAirVehicleTech1', weaponMode: '直升机形态', statuses: ['ADVANCED_MISSILE_PACKS'] };
  assert.deepEqual(ids(vx), ['JapanAntiAirVehicleTech1_AirMissileLauncher_JapanAdvancedMissilePacks']);
});

test('IFV passengers replace the empty launcher pair with their own weapons', () => {
  const typeId = 'AlliedAntiAirVehicleTech1';
  const mode = (weaponMode: string) => ({ typeId, weaponMode });
  assert.equal(attackProfile(mode('导弹'), air)?.range, 300);
  assert.equal(attackProfile(mode('反装甲导弹'), air)?.range, 150);
  assert.deepEqual(ids(mode('高射炮'), vehicle), []);
  assert.deepEqual(ids(mode('动员兵机枪')), ['AAAVT1_MachineGun']);
  assert.deepEqual(ids(mode('帝国武士机枪')), ['AAAVT1_JapanMachineGun']);
  assert.deepEqual(
    weaponProfiles(mode('手里剑')).map(w => [w.minimumRange, w.range]),
    [[35, 150]],
  );
  assert.deepEqual(ids(mode('维修')), []);
  assert.deepEqual(ids(mode('载员模式')), []);
});

test('water-only torpedoes are conditional even for the Riptide ground production variant', () => {
  const submerged = { domain: 'submerged' } as const;
  for (const typeId of ['AlliedAntiInfantryVehicle', 'AlliedAntiInfantryVehicle_Ground']) {
    assert.deepEqual(ids({ typeId, weaponMode: '陆地形态' }, submerged), []);
    assert.deepEqual(ids({ typeId, weaponMode: '水上形态' }, submerged), ['AlliedAntiInfantryVehicleTorpedoLauncher']);
  }
  const riptide = { kind: 'riptide', weaponMode: '水上形态', directAttack: true, position: { x: 0, y: 0 } } as const;
  const ship = {
    ...vehicle,
    typeId: 'JapanAntiVehicleShip',
    position: { x: 150, y: 0 },
    health: { current: 1, max: 1 },
  };
  const profile = attackProfile(riptide, ship)!;
  assert.equal(profile.weapons.length, 2);
  assert.equal(profile.damage, undefined);
  assert.equal(profile.orderRange, 150);
  assert.equal(attackReason(riptide, ship), undefined);
});

test('the Rocket Angel whip excludes buildings and airborne vehicles accepted by its missiles', () => {
  const typeId = 'JapanAntiVehicleInfantryTech3';
  const missiles = { typeId, weaponMode: '火箭' };
  const whip = { typeId, weaponMode: '瘫痪鞭' };
  for (const target of [air, building]) {
    assert.equal(attackProfile(missiles, target)?.range, 150);
    assert.deepEqual(ids(whip, target), []);
  }
  assert.equal(attackProfile(whip, { targetKind: 'infantry' })?.range, 250);
});

test('disabled weapons, utility slots and submerged dummy weapons do not masquerade as attacks', () => {
  for (const [typeId, weaponMode] of [
    ['AlliedAntiInfantryInfantry', '盾牌'],
    ['AlliedAntiVehicleVehicleTech3', '幻影力场'],
    ['AlliedAntiNavyShipTech1', '黑洞装甲'],
    ['AlliedAntiStructureVehicle', '护盾开启'],
    ['SovietAntiNavyShipTech2', '潜航'],
    ['JapanAntiVehicleVehicleTech1_Naval', '纳米装甲'],
    ['JapanMiner', '采矿'],
    ['JapanAntiVehicleInfantry', '掘地'],
  ]) {
    assert.deepEqual(ids({ typeId, weaponMode }), [], typeId);
  }
  assert.deepEqual(ids({ typeId: 'AlliedBaseDefenseAdvanced' }), ['AlliedBaseDefenseAdvancedPrismCannon']);
  assert.deepEqual(ids({ typeId: 'UnknownTemplate' }), []);
});
