import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  armorProfile,
  Collection,
  crushMatchup,
  crushProfile,
  estimateDamage,
  gameCatalog,
  gameObject,
  locomotorProfile,
  unitDomain,
  unitProfile,
  weaponLoadout,
  weaponProfiles,
} from '@ra3-agent/sdk';

const { objects, units } = gameCatalog;
const registered = objects.filter(o => o.category === 'unit');

test('one frozen unit profile per XML form, including all production and observed templates', () => {
  assert.equal(units.length, 89);
  assert.equal(new Set(units.map(u => u.template)).size, 89);
  assert.equal(new Set(units.map(u => u.family)).size, 77);
  assert.equal(registered.length, 84);
  const products = new Set(objects.flatMap(o => o.products ?? []));
  assert.equal(registered.filter(o => products.has(o.id)).length, 81);
  for (const u of units) {
    assert.equal(unitProfile(u.template), u);
    assert.equal(unitProfile(u.name)?.template, u.family);
    assert.equal(unitProfile(u.english)?.template, u.family);
    assert.ok(u.health > 0 && u.shroudRange >= 0 && u.geometry.length && u.speeds.length, u.template);
    assert.ok(Object.isFrozen(u.armors[0].damage));
    assert.deepEqual(weaponLoadout(u.template)?.kindOf, u.kindOf);
  }
  const profiles = registered.map(o => {
    const u = unitProfile({ typeId: o.id })!;
    assert.equal(u.template, o.template);
    assert.equal(u.faction, o.faction);
    assert.ok(u.shroudRange > 0, u.template);
    return u;
  });
  const bindings = profiles.flatMap(u => u.armors);
  assert.equal(bindings.length, 240);
  assert.equal(new Set(bindings.map(a => a.id)).size, 71);
  assert.equal(bindings.filter(a => a.condition === 'NORMAL' && a.side === 105 && a.rear === 110).length, 34);
  assert.equal(profiles.flatMap(u => u.crusher.conditions).length, 96);
  assert.equal(unitProfile('AlliedAttackDrone')?.category, 'spawned');
  assert.equal(gameObject('AlliedAttackDrone'), undefined);
  assert.equal(unitProfile({ typeId: 'unknown', kind: 'guardian' }), undefined);
  assert.equal(unitProfile('AlliedRefinery'), undefined);
  assert.equal(unitProfile(undefined), undefined);
});

test('family queries combine land and naval variants while exact templates retain their IDs', () => {
  const items = [
    'SovietAntiAirShip_Ground',
    'SovietAntiAirShip',
    'JapanNavyScoutShip',
    'JapanAntiAirShip',
    'SovietAntiNavyShipTech2',
    'AlliedAntiNavyShipTech1',
  ].map(key => ({
    typeId: gameObject(key)!.id,
    available: false,
    position: { x: 0, y: 0 },
  }));
  const fleet = new Collection(items);
  assert.equal(fleet.ofType('SovietAntiAirShip_Ground').count, 1);
  assert.equal(fleet.ofFamily('牛蛙载具').count, 2);
  assert.equal(fleet.ofFamily(items[0].typeId).count, 2);
  assert.equal(fleet.ofFamily('unknown').count, 0);
  assert.deepEqual(
    fleet.withTag('SUBMARINE').map(u => unitProfile(u)?.name),
    ['长枪迷你潜艇', '海翼', '阿库拉潜艇'],
  );
  assert.equal(fleet.ofFamily('阿库拉潜艇').first, items[4]);
  const riptides = new Collection(
    ['AlliedAntiInfantryVehicle', 'AlliedAntiInfantryVehicle_Ground'].map(key => ({
      ...items[0],
      typeId: gameObject(key)!.id,
    })),
  );
  assert.equal(riptides.ofType('riptide').count, 2);
  assert.equal(riptides.ofType('AlliedAntiInfantryVehicle_Ground').count, 1);
  assert.equal(riptides.excludeType(riptides.first!.typeId).count, 1);
  assert.deepEqual(
    units
      .filter(u => u.kindOf.includes('SUBMARINE'))
      .map(u => u.template)
      .sort(),
    ['JapanAntiAirShip', 'JapanNavyScoutShip', 'SovietAntiNavyShipTech2'],
  );
});

test('unit geometry, sight, detection and carrying capacity remain separate from dynamic observations', () => {
  const u = unitProfile('guardian')!;
  assert.deepEqual(
    [u.health, u.price, u.buildSeconds, u.sight, u.shroudRange, u.detectionRange],
    [480, 950, 10, 200, 500, null],
  );
  const shape = u.geometry[0];
  assert.deepEqual([shape.type, shape.majorRadius, shape.minorRadius, shape.height], ['BOX', 20, 12, 17]);
  assert.equal(unitProfile('attack_dog')?.detectionRange, 300);
  assert.equal(unitProfile('SovietScoutInfantry')?.detectionRange, 301);
  assert.equal(unitProfile('ifv')?.transportCapacity, 1);
  assert.equal(unitProfile('riptide')?.transportCapacity, 5);
  assert.equal(unitProfile('阿库拉潜艇')?.powers[0].reload, 60);
});

test('choose the current surface and form independently of where a unit was produced', () => {
  const ship = { typeId: 'AlliedAntiNavyShipTech1' };
  assert.equal(locomotorProfile(ship), undefined);
  assert.equal(locomotorProfile({ ...ship, overWater: false })?.value, 50);
  assert.equal(locomotorProfile({ ...ship, overWater: true })?.value, 75);
  const wing = { typeId: 'JapanAntiAirShip', overWater: true };
  assert.equal(unitDomain({ ...wing, weaponMode: '海翼形态' }), undefined);
  assert.equal(unitDomain({ ...wing, submerged: true }), 'submerged');
  assert.equal(unitDomain({ ...wing, submerged: false, airborne: false }), 'water');
  assert.equal(unitDomain({ ...wing, airborne: true }), 'air');
  assert.equal(locomotorProfile({ ...wing, airborne: true })?.value, 150);
  assert.equal(locomotorProfile({ ...wing, submerged: true }, 'ATTACKING')?.value, 125);
  assert.equal(armorProfile({ ...wing, airborne: true })?.damage.EXPLOSIVE, 75);
  assert.equal(armorProfile({ ...wing, airborne: true, shrunk: true }), undefined);
  assert.deepEqual(weaponProfiles({ ...wing, weaponMode: '潜航' }), []);
  for (const [typeId, damage] of [
    ['JapanNavyScoutShip', 50],
    ['SovietAntiNavyShipTech2', 140],
  ] as const) {
    const torpedo = weaponProfiles({ typeId, submerged: false })[0];
    assert.deepEqual([torpedo.range, torpedo.damage], [150, damage]);
    assert.deepEqual(weaponProfiles({ typeId, submerged: true }), []);
  }
});

test('crush levels preserve model condition order and report ambiguous inheritance', () => {
  const apoc = 'SovietAntiVehicleVehicleTech3';
  assert.equal(crushMatchup('guardian', 'peacekeeper')?.comparison, 'higher');
  assert.equal(crushMatchup('guardian', 'guardian')?.comparison, 'equal');
  assert.equal(crushMatchup(apoc, apoc)?.comparison, 'lower');
  assert.deepEqual(crushProfile(apoc), { crusherLevel: 30, crushableLevel: 31, condition: 'NORMAL' });
  assert.equal(crushProfile({ kind: 'guardian', shrunk: true })?.crushableLevel, 1);
  const miner = { typeId: 'AlliedMiner_Naval', overWater: true };
  assert.equal(crushProfile(miner)?.crusherLevel, 1);
  assert.equal(crushProfile({ ...miner, overWater: false })?.crusherLevel, 20);
  assert.equal(crushProfile({ ...miner, shrunk: true }), undefined);
  assert.equal(crushMatchup('unknown', 'guardian'), undefined);
  const burrowed = { typeId: 'JapanAntiVehicleInfantry_Ambush', weaponMode: '掘地' };
  assert.equal(crushProfile(burrowed)?.crushableLevel, 30);
  assert.equal(crushProfile({ ...burrowed, modelConditions: ['ATTACKING'] })?.crushableLevel, 10);
  assert.equal(armorProfile(burrowed)?.condition, 'IN_SPIDER_HOLE');
  assert.equal(crushProfile({ typeId: 'JapanAntiStructureShip', weaponMode: '冲撞' })?.crusherLevel, 40);
});

test('damage preview preserves immunity, conditional armor and directional uncertainty', () => {
  const shield = { kind: 'peacekeeper', alternateMode: true };
  const shot = weaponProfiles({ kind: 'peacekeeper' })[0].damageParts[0];
  assert.equal(armorProfile(shield)?.damage.EXPLOSIVE, 5000);
  assert.equal(armorProfile('SovietAntiVehicleVehicleTech3')?.damage.EXPLOSIVE, 250);
  assert.equal(armorProfile({ ...shield, alternateMode: false })?.damage.GUN, 100);
  assert.equal(armorProfile({ kind: 'guardian', armorCondition: 'PLAYER_UPGRADE' }), undefined);
  assert.equal(armorProfile({ kind: 'guardian', armorCondition: 'SECONDARY_DAMAGE' })?.default, 90000);
  const hit = estimateDamage(shot, shield)!;
  assert.deepEqual([hit.min, hit.max, hit.damage], [8, 40, undefined]);
  assert.equal(estimateDamage(shot, shield, { side: 'front' })?.damage, 8);
  assert.equal(estimateDamage(shot, 'guardian', { side: 'side' })?.damage, 21);
  assert.equal(estimateDamage(shot, 'guardian', { side: 'rear' })?.damage, 22);
  assert.equal(estimateDamage({ ...shot, type: 'MELEE' }, 'guardian')?.damage, 0);
  assert.equal(estimateDamage({ ...shot, type: 'toString' }, 'guardian')?.hits.front, 40);
  assert.equal(estimateDamage(shot, { kind: 'guardian', shrunk: true })?.damage, 80);
  assert.equal(
    estimateDamage(shot, 'guardian', { side: 'front', armorModifier: 'AttributeMod_TargetPainted' })?.damage,
    30,
  );
  assert.equal(estimateDamage(shot, 'guardian', { armorModifier: 'unknown' }), undefined);
  const nano = { typeId: 'JapanAntiVehicleVehicleTech1_Naval', weaponMode: '纳米装甲' };
  assert.equal(estimateDamage(shot, nano)?.hits.front, 10);
  assert.equal(estimateDamage(shot, nano, { armorModifier: 'AttributeMod_TargetPainted' }), undefined);
  assert.equal(estimateDamage(shot, { typeId: 'SovietMiner', weaponMode: '反应装甲' })?.armorMultiplier, 0.25);
  assert.equal(estimateDamage(shot, { typeId: 'AlliedAntiNavyShipTech1', alternateMode: true })?.armorMultiplier, 0.65);
  assert.equal(estimateDamage({ ...shot, type: 'HEALING' }, shield), undefined);
  assert.equal(estimateDamage({ ...shot, estimate: true }, shield), undefined);
  assert.equal(estimateDamage({ ...shot, unit: 'secondary' }, shield), undefined);
  assert.equal(estimateDamage(shot, 'unknown'), undefined);
});

test('apply per-target factors once without folding burst, radius or taper into the estimate', () => {
  const miner = { typeId: 'AlliedMiner' };
  const [bomb] = weaponProfiles({ kind: 'vindicator' }, miner)[0].damageParts;
  const hit = estimateDamage(bomb, miner)!;
  assert.equal(bomb.value, 120);
  assert.equal(hit.targetMultiplier, 0.28);
  assert.equal(hit.min, 33.6);
  assert.ok(Math.abs(hit.max - 36.96) < 1e-6);
  assert.equal(estimateDamage(bomb, 'AlliedMiner_Naval')?.targetMultiplier, 1);
  assert.equal(estimateDamage(bomb, 'SovietAntiVehicleVehicleTech3', { side: 'front' })?.damage, 300);
});
