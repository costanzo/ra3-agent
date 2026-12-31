import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attackProfile, gameCatalog, targetDamageMultiplier, weaponLoadout, weaponProfiles } from '@ra3-agent/sdk';

const { weapons, loadouts } = gameCatalog.weaponCatalog;

test('the Vindicator keeps nominal damage separate from target-specific warhead factors', () => {
  const bomber = { kind: 'vindicator' };
  const miner = { typeId: '0x2A196E71' };
  const profile = attackProfile(bomber, miner)!;
  assert.equal(profile.damage, 120);
  const [part] = profile.weapons[0].damageParts;
  assert.deepEqual([part.value, part.type, part.radius, part.damageTaperOff], [120, 'EXPLOSIVE', 10, 25]);
  assert.deepEqual(part.radiusAffects, ['ALLIES', 'ENEMIES', 'NEUTRALS']);
  assert.equal(targetDamageMultiplier(part, miner), 0.28);
  assert.equal(targetDamageMultiplier(part, { typeId: 'JapanWarFactoryEgg' }), 0.5);
  assert.equal(targetDamageMultiplier(part, { typeId: 'AlliedRefinery' }), 0.75);
  assert.equal(targetDamageMultiplier(part, { kind: 'guardian' }), 1);
  assert.equal(targetDamageMultiplier(part, { targetKind: 'vehicle' }), undefined);
  const [rocket] = weapons.SovietAntiStructureShipV4Rocket.damage;
  assert.equal(targetDamageMultiplier(rocket, {}), undefined);
  assert.equal(targetDamageMultiplier(rocket, { relationship: 'ALLIES' }), 0.5);
  assert.equal(targetDamageMultiplier(rocket, { relationship: 'ENEMIES' }), 1);
});

test('all ten cores match KindOf filters after expanding EA aliases and quoted suffixes', () => {
  for (const loadout of Object.values(loadouts)) assert.ok(loadout.kindOf.every(kind => !/[='$]/.test(kind)));
  const cores = gameCatalog.objects.filter(o => o.deploysInto);
  assert.equal(cores.length, 10);
  const [part] = weapons.SovietScoutVehicleMeleeWeapon.damage;
  for (const { id } of cores) {
    assert.ok(weaponLoadout(id)!.kindOf.includes('VEHICLE'));
    assert.equal(targetDamageMultiplier(part, { typeId: id }), 0.6);
  }
  assert.ok(weaponLoadout('JapanTechStructureEgg')!.kindOf.includes('FS_TECHNOLOGY'));
  assert.equal(targetDamageMultiplier(part, { typeId: 'AlliedMiner' }), 1);
});

test('shotgun geometry and Yari owner-only effects remain distinct from target damage', () => {
  const [shot] = weapons.AlliedAntiInfantryInfantryShotgun.damage;
  assert.deepEqual([shot.radius, shot.arcDegrees, shot.atSelfPosition, shot.damageTaperOff], [155, 5, true, 25]);
  const yari = weapons.JapanNavalScoutShipKamikazeAttackWarhead;
  assert.equal(yari.killsOwner, true);
  assert.deepEqual(
    yari.damage.map(p => [p.value, p.radius, targetDamageMultiplier(p, { typeId: 'SovietMiner' })]),
    [
      [500, 25, 0.5],
      [650, 50, 0.5],
    ],
  );
  assert.equal(yari.damage[0].forbiddenUpgrade, yari.damage[1].requiredUpgrade);
  assert.deepEqual(weapons.JapanBalloonBombSuicideWeapon.damage, []);
  assert.equal(weapons.JapanBalloonBombSuicideWeapon.killsOwner, true);
});

test('observed water, submerged and airborne states override mode labels for shooters and targets', () => {
  const seaWing = { typeId: 'JapanAntiAirShip', weaponMode: '天翼形态' };
  assert.deepEqual(weaponProfiles({ ...seaWing, submerged: true }), []);
  assert.equal(weaponProfiles({ ...seaWing, airborne: false, submerged: false })[0].id, 'JapanAntiAirShipWeapon');
  assert.equal(weaponProfiles({ ...seaWing, airborne: true, weaponMode: '海翼形态' })[0].id, 'JapanAntiAirShipGun');
  for (const typeId of ['JapanNavyScoutShip', 'SovietAntiNavyShipTech2']) {
    const target = { typeId: 'JapanAntiVehicleShip' };
    assert.deepEqual(weaponProfiles({ typeId, weaponMode: '水面', submerged: true }, target), []);
    assert.ok(weaponProfiles({ typeId, weaponMode: '潜航', submerged: false }, target).length);
  }
  const riptide = { kind: 'riptide', weaponMode: '陆地形态', overWater: true };
  const sub = { ...seaWing, submerged: true };
  assert.deepEqual(
    weaponProfiles(riptide, sub).map(p => p.id),
    ['AlliedAntiInfantryVehicleTorpedoLauncher'],
  );
  assert.deepEqual(weaponProfiles({ ...riptide, weaponMode: '水上形态', overWater: false }, sub), []);
  assert.deepEqual(weaponProfiles(riptide, { ...sub, submerged: false, airborne: true }), []);
  const tank = { kind: 'guardian', weaponMode: '水上形态' };
  assert.equal(weaponProfiles(riptide, { ...tank, overWater: false }).length, 1);
  assert.equal(weaponProfiles(riptide, { ...tank, overWater: true }).length, 2);
});
