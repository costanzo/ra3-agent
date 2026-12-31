import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unitActionReason, type Actor, type Point, type Snapshot, type Vehicle } from '@ra3-agent/sdk';
import { contacts } from '../../examples/allied-armored-push/src/targets';
import { distance } from '../../examples/allied-infantry-rush/src/config';
import { clearance } from '../../examples/allied-infantry-rush/src/movement';
import { Combat } from '../../examples/allied-joint-offensive/src/combat';
import { Flank } from '../../examples/allied-joint-offensive/src/flank';
import { Pace, passage, routes, type Route } from '../../examples/allied-joint-offensive/src/routes';
import { battleSnapshot } from './fixtures';

const health = { current: 100, max: 100 };
const terrain = {
  name: 'map_mp_2_rao1',
  width: 5300,
  height: 3800,
  step: 100,
  columns: 54,
  rows: 39,
  waterHeight: 200,
  elevations: Array.from({ length: 54 * 39 }, (_, i) => (i >= 54 * 13 && i < 54 * 27 ? 210 : 190)),
};
const ship = (id: string, typeId: string, p: Point): Actor => ({
  id,
  typeId,
  position: { ...p, z: 200 },
  abilities: [],
  available: true,
  health,
  alternateMode: false,
});
const acv = (id: string, position: Point): Vehicle => ({
  id,
  kind: 'riptide',
  position,
  health,
  available: true,
  directAttack: true,
});
const building = (id: string, typeId: string, position: Point) => ({
  id,
  typeId,
  position,
  health,
  ownership: 'enemy' as const,
  playerId: 2,
  constructionYard: typeId === '0x356FA3A9',
});

function fleet(r: Route) {
  const orders = new Combat(() => {}),
    flank = new Flank(() => {}),
    pace = new Pace();
  return (time: number, actors: Actor[], patch: Partial<Snapshot> = {}, cleanup = false) => {
    const base = battleSnapshot({
      terrain,
      source: 'native',
      mode: 'control',
      sequence: time,
      capturedAt: time,
      matchId: r.name,
      roster: { self: { id: 1, unitsComplete: true }, allies: [], enemies: [{ id: 2 }] },
      capabilities: {
        canControl: true,
        canTrain: true,
        canBuild: true,
        directAttack: true,
        directBuildingAttack: true,
        moveTo: true,
      },
      economy: { complete: false, credits: null, remainingQueueCost: 0 },
      producers: [],
      yards: [],
      structures: [{ kind: 'AlliedNavalYard', position: { ...r.dock, z: 190 } }],
      units: [],
      enemies: [],
      buildings: [],
      actors,
      ...patch,
    });
    const f: Snapshot = {
      ...base,
      observedUnits: patch.observedUnits ?? [
        ...base.observedUnits,
        ...actors.map(u => ({
          ...u,
          id: 'obs-' + u.id,
          controlId: u.id,
          ownership: 'local' as const,
          contained: false,
        })),
      ],
    };
    const targets = contacts(f, r.home),
      actions = orders.begin(f, targets);
    const cars = [...(f.vehicles ?? [])];
    flank.assess(f, r, cars, pace, true);
    flank.step(f, r, cars, targets, orders, { launch: true, release: false, cleanup, defendedBeach: false });
    for (const a of actions) {
      assert.ok('unitId' in a && a.type !== 'attack');
      assert.equal(unitActionReason(f, a), undefined);
      if (a.type === 'move') {
        const u = [...actors, ...cars].find(u => u.id === a.unitId)!;
        assert.ok(passage(f, u.position, a.target, 'water'));
      }
    }
    const at = (id: string) => actions.find(a => 'unitId' in a && a.unitId === id);
    const goal = (id: string) => {
      const a = at(id);
      assert.ok(a?.type === 'move', JSON.stringify(a));
      return a.target;
    };
    return { actions, at, goal };
  };
}

for (const r of routes) {
  test('shipyard reinforcements use the outer lane and the destroyer screens the pair · ' + r.name, () => {
    const step = fleet(r);
    const spawn = { x: r.dock.x, y: r.dock.y + Math.sign(r.sea[2].y - r.dock.y) * 120 };
    const pair = (p: Point) => [acv('21', p), acv('22', p)];
    const exit = step(1, [], { vehicles: pair(spawn) }).goal('21');
    assert.deepEqual(exit, { x: r.dock.x, y: r.sea[2].y });
    const orders = step(2, [ship('30', '0x5AE534FC', r.sea[2]), ship('31', '0x8ACA3F75', r.sea[2])], {
      vehicles: pair(exit),
    });
    assert.deepEqual(orders.goal('21'), r.sea[3]);
    assert.ok(distance(orders.goal('30'), r.sea[4]) < distance(exit, r.sea[4]));
    assert.deepEqual(orders.goal('31'), r.middle);
  });

  test('visible sea objectives guide autonomous gun range, carrier standoff and escort · ' + r.name, () => {
    const step = fleet(r);
    const group = ['0x5AE534FC', '0x2E211A99', '0x8ACA3F75', '0x09705D80'].map((id, i) =>
      ship(String(30 + i), id, r.sea[2]),
    );
    const mine = building('100', '0x5D02B20C', r.middle);
    const dock = building('101', '0x263DA9AF', r.sea[3]);
    const yard = building('102', '0x356FA3A9', r.sea[4]);
    const run = step(1, group, { buildings: [yard, dock, mine], vehicles: [acv('21', r.sea[2])] }, true);
    assert.ok(distance(run.goal('30'), r.middle) <= 150);
    assert.ok(distance(run.goal('31'), r.sea[2]) < 180);
    assert.ok(distance(run.goal('32'), r.middle) <= 100);
    assert.ok(distance(run.goal('33'), r.middle) > 650);
    assert.ok(distance(run.goal('21'), r.middle) <= 150);
    assert.ok(distance(step(2, group, { buildings: [yard, dock] }).goal('30'), dock.position) <= 150);
    assert.ok(distance(step(3, group, { buildings: [yard] }).goal('30'), yard.position) <= 150);
  });
}

test('destroyers separate firing positions and damaged ships leave the front for the yard perimeter', () => {
  const r = routes[0],
    step = fleet(r);
  const lead = ship('30', '0x5AE534FC', r.sea[2]);
  const escort = ship('31', '0x5AE534FC', r.sea[2]);
  const target = building('100', '0x5D02B20C', r.middle);
  const wave = step(1, [lead, escort], { buildings: [target] });
  assert.ok(distance(wave.goal('30'), wave.goal('31')) > 90);
  assert.ok(distance(wave.goal('31'), target.position) <= 150);
  const damaged = { ...escort, position: { ...wave.goal('31'), z: 200 }, health: { current: 34, max: 100 } };
  const withdraw = step(2, [lead, damaged], { buildings: [target] });
  const gap = distance(withdraw.goal('31'), r.dock);
  assert.ok(gap > 155 && gap < 260);
});

test('nearby enemy vessel diverts the destroyer, air contact overrides jamming for 6.5s', () => {
  const r = routes[0],
    step = fleet(r);
  const lead = ship('30', '0x5AE534FC', r.middle),
    foil = ship('31', '0x2E211A99', r.middle);
  const enemy = {
    id: '202',
    playerId: 2,
    health,
    typeId: '0xFC5E3314',
    position: { x: 2910, y: 850 },
    targetKind: 'vehicle' as const,
  };
  const jet = { ...enemy, id: '203', airborne: true, targetKind: 'aircraft' as const, typeId: '0x3C82B910' };
  const intercept = step(1, [lead, foil], { enemies: [enemy], buildings: [building('201', '0x5D02B20C', r.sea[3])] });
  assert.ok(distance(intercept.goal('30'), enemy.position) <= 150);
  const jam = intercept.at('31');
  assert.ok(jam?.type === 'set_mode' && jam.alternate);
  const aa = step(100, [lead, { ...foil, alternateMode: true }], { enemies: [enemy, jet] }).at('31');
  assert.ok(aa?.type === 'set_mode' && !aa.alternate);
  const cover = step(200, [lead, foil], { enemies: [enemy, jet] });
  assert.ok(distance(cover.goal('31'), jet.position) < 300);
  assert.notEqual(step(6699, [lead, foil], { enemies: [enemy] }).at('31')?.type, 'set_mode');
  assert.equal(step(6700, [lead, foil], { enemies: [enemy] }).at('31')?.type, 'set_mode');
});

test('ship avoids yard and neutral observation post, ignores manual, mismatched and contained observations', () => {
  const r = routes[0],
    step = fleet(r);
  const lead = ship('30', '0x5AE534FC', { x: 1050, y: r.dock.y });
  const post = { ...building('202', '0xAE378830', { x: 2100, y: 850 }), ownership: 'neutral' as const };
  const goal = step(1, [lead], { buildings: [post] }).goal('30');
  assert.ok(clearance(lead.position, goal, r.dock) >= 155);
  assert.ok(clearance(lead.position, goal, post.position) >= 100);
  for (const id of ['30', 'obs-30']) assert.deepEqual(step(2, [lead], { manualUnits: [id] }).actions, []);
  const row = { ...lead, id: 'obs-30', controlId: '30', ownership: 'local' as const, contained: false };
  for (const changed of [
    { ...row, contained: true },
    { ...row, typeId: '0x2E211A99' },
    { ...row, ownership: 'enemy' as const },
  ])
    assert.deepEqual(step(3, [lead], { observedUnits: [changed] }).actions, []);
});
