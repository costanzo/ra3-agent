import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, gameObject } from '@ra3-agent/sdk';
import { readFrame } from '../../runtime/src/adapters/bridge-adapter';
import { snapshotForBot } from '../../runtime/src/bot/actions';
import type { Snapshot as Sample } from '../../runtime/src/feed';

type Row = Sample['units'][number];
const position = { x: 100, y: 200, z: 35 };
const health = { current: 90, max: 100 };

function capture(units: Row[], enemies: Row[] = [], allies: Row[] = []) {
  const matchId = 'unit-observations';
  const frame = readFrame(
    {
      connection: 'connected',
      status: {
        gamePhase: 'in_match',
        matchId,
        source: 'native',
        buildSupport: 'supported',
        gameBuild: null,
        snapshotState: 'fresh',
      },
      snapshotReason: null,
      sound: null,
      snapshot: {
        matchId,
        sequence: 1,
        capturedAt: new Date(1000).toISOString(),
        freshness: 'fresh',
        player: { id: 1, faction: 'allies', credits: 1000 },
        units,
        unitCount: units.length,
        allies: [{ player: { id: 2, credits: null }, units: allies, unitCount: allies.length }],
        enemies: [{ playerId: 3, units: enemies, unitCount: enemies.length }],
      },
    },
    1000,
    true,
  );
  assert.ok(frame.world);
  const snapshot = snapshotForBot({ frame, mode: 'control' });
  return { snapshot, world: createWorld(snapshot) };
}

test('body angle, water and submersion survive independent form labels and ownership', () => {
  const sub: Row = {
    typeId: '0xB142DEC6',
    name: '海翼',
    faction: 'japan',
    position,
    health,
    facing: -1.5,
    overWater: true,
    airborne: false,
    submerged: true,
    weaponMode: '海翼形态',
  };
  const { snapshot, world } = capture(
    [{ ...sub, nativeId: 10, nativeControl: { stance: 'guard' } }],
    [
      { ...sub, observationId: '30', localVisibility: 'visible' },
      { ...sub, observationId: '31', localVisibility: 'unknown' },
      { ...sub, observationId: '32', localVisibility: 'hidden' },
      { ...sub, observationId: '33', localVisibility: 'visible', containment: 'transported' },
    ],
    [{ ...sub, observationId: '20', facing: 0, weaponMode: '天翼形态', airborne: true, submerged: false }],
  );
  assert.equal(snapshot.enemies.length, 1);
  assert.equal(snapshot.observedUnits.length, 3);
  for (const unit of [snapshot.actors![0], world.self.units.first!, snapshot.enemies[0], world.enemies.units.first!]) {
    assert.equal(unit.facing, -1.5);
    assert.equal(unit.position.z, 35);
    assert.equal(unit.faction, 'japan');
    assert.equal(unit.weaponMode, '海翼形态');
    assert.equal(unit.airborne, false);
    assert.equal(unit.overWater, true);
    assert.equal(unit.submerged, true);
  }
  const ally = world.allies.units.first!;
  assert.equal(ally.facing, 0);
  assert.equal(ally.airborne, true);
  assert.equal(ally.submerged, false);
  assert.equal(ally.overWater, true);
  assert.equal(ally.available, false);
});

test('all local control views retain the same pose without inferring one from orders', () => {
  const units = ['peacekeeper', 'guardian', 'vindicator'].map((kind, i): Row => {
    const def = gameObject(kind)!;
    return {
      typeId: def.id,
      name: def.name,
      position,
      health,
      nativeId: i + 10,
      nativeControl: { directAttack: true },
      facing: i,
      airborne: i === 2,
      overWater: false,
    };
  });
  const { snapshot } = capture(units);
  for (const [i, unit] of [snapshot.units[0], snapshot.vehicles![0], snapshot.aircraft![0]].entries()) {
    assert.equal(unit.facing, i);
    assert.equal(unit.airborne, i === 2);
    assert.equal(unit.overWater, false);
    assert.equal(unit.position.z, 35);
    assert.equal(unit.submerged, undefined);
  }
});

test('missing or invalid readings and contained units do not gain a synthetic pose', () => {
  const sub = { typeId: '0x8D0A384A', name: '阿库拉潜艇', position, health };
  const { world } = capture([
    { ...sub, weaponMode: '潜航' },
    { ...sub, facing: Number.NaN },
    { ...sub, containment: 'garrisoned', facing: 1, submerged: true, overWater: true, airborne: false },
    { typeId: '0xB142DEC6', name: '海翼', position, weaponMode: '天翼形态' },
  ]);
  for (const unit of world.self.units.take(3)) {
    assert.equal(unit.facing, undefined);
    assert.equal(unit.overWater, undefined);
    assert.equal(unit.submerged, undefined);
    assert.equal(unit.airborne, undefined);
  }
  assert.equal(world.self.units.ofType('JapanAntiAirShip').first!.airborne, true);
});
