import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { terrainAt, unitActionReason, type Action, type Point, type Snapshot, type Vehicle } from '@ra3-agent/sdk';
import { battleSnapshot } from './fixtures';
import { BotProcess } from '../../runtime/src/bot/process';
import Bot from '../../examples/allied-joint-offensive/src/bot';
import { routes, Island, crossing, type Route } from '../../examples/allied-joint-offensive/src/routes';
import { Director } from '../../examples/allied-joint-offensive/src/director';
import { distance } from '../../examples/allied-infantry-rush/src/config';

const health = { current: 100, max: 100 };
const terrain = {
  name: 'map_mp_2_rao1',
  width: 5300,
  height: 3800,
  columns: 54,
  rows: 39,
  step: 100,
  waterHeight: 200,
  elevations: Array.from({ length: 54 * 39 }, (_, i) => {
    const y = Math.floor(i / 54);
    return y >= 13 && y <= 26 ? 210 : 190;
  }),
  landmarks: { starts: routes.map((r, i) => ({ ...r.home, slot: i + 1 })), oreNodes: [] },
};
const west = routes[0];
const location = (p: Point) => ({ ...p, z: 210 });
const car = (id: string, kind: Vehicle['kind'], position: Point): Vehicle => ({
  id,
  kind,
  position,
  health,
  available: true,
  directAttack: true,
  alternateMode: kind === 'guardian' ? false : undefined,
});
const ground = (p: Point) =>
  Array.from({ length: 5 }, (_, i) => ({
    id: String(11 + i),
    kind: i < 2 ? ('peacekeeper' as const) : ('javelin' as const),
    position: p,
    health,
    available: true,
    directAttack: true,
  }));
const armor = (p: Point) => [car('21', 'guardian', p), car('22', 'guardian', p), car('23', 'ifv', p)];
const side = (p: Point) => [car('31', 'riptide', p), car('32', 'riptide', p)];
const site = (position: Point, id = '901', typeId = '0x5D02B20C') => ({
  ownership: 'enemy' as const,
  constructionYard: false,
  health,
  playerId: 2,
  id,
  typeId,
  position,
});
const at = (actions: Action[], id: string) => actions.find(a => 'unitId' in a && a.unitId === id);
function frame(r: Route, now: number, front = r.home, flank = r.home, update: Partial<Snapshot> = {}) {
  return battleSnapshot({
    source: 'native',
    mode: 'control',
    matchId: r.name,
    sequence: now,
    capturedAt: now,
    terrain,
    roster: { self: { id: 1, unitsComplete: true }, allies: [], enemies: [{ id: 2 }] },
    capabilities: {
      canControl: true,
      canBuild: true,
      canTrain: true,
      directAttack: true,
      directBuildingAttack: true,
      moveTo: true,
    },
    yards: [{ id: '1', position: location(r.home), available: false, costs: {}, queue: [] }],
    economy: { complete: false, credits: null, remainingQueueCost: 0 },
    structures: [],
    producers: [],
    buildings: [],
    enemies: [],
    units: ground(front),
    vehicles: [...armor(front), ...side(flank)],
    ...update,
  });
}

test('joint strategy requires Infinity Isle dimensions and one local spawn, retaining MCV origin after deployment', () => {
  const f = frame(west, 1);
  for (const patch of [
    { terrain: undefined },
    { terrain: { ...terrain, name: 'snow' } },
    { terrain: { ...terrain, width: 5000 } },
    { yards: [{ ...f.yards[0], position: location({ x: 2710, y: 1600 }) }] },
    {
      terrain: {
        ...terrain,
        landmarks: { starts: [terrain.landmarks.starts[0], terrain.landmarks.starts[0]], oreNodes: [] },
      },
    },
  ]) {
    assert.deepEqual(new Bot().onStep({ ...f, ...patch }), []);
  }
  const island = new Island();
  assert.equal(
    island.identify({ ...f, yards: [], deployment: [{ id: '8', position: location(west.home), available: true }] }),
    west,
  );
  assert.equal(island.identify({ ...f, yards: frame(routes[1], 2).yards }), west);
  assert.equal(island.identify({ ...f, terrain: undefined }), undefined);
});

for (const r of routes)
  test('joint column and flank use observed waypoints and rendezvous · ' + r.name, async t => {
    const worker = new BotProcess(resolve('examples/allied-joint-offensive/dist/bot.cjs'));
    t.after(() => worker.end());
    let now = 0;
    const advance = async (front: Point, flank: Point, patch: Partial<Snapshot> = {}) => {
      const f = frame(r, ++now, front, flank, patch);
      const { actions, drawings } = await worker.step({ snapshot: f, results: [] });
      assert.ok(drawings?.some(s => s.type === 'path' && s.points.some(p => distance(p, r.sea[2]) < 1)));
      const ids = new Set<string>();
      for (const a of actions)
        if ('unitId' in a) {
          assert.equal(unitActionReason(f, a), undefined);
          assert.ok(!ids.has(a.unitId));
          ids.add(a.unitId);
        }
      return actions;
    };
    const start = await advance(r.home, r.home);
    assert.equal(at(start, '31')?.task?.id, 'joint-flank');
    const repeated = at(await advance(r.home, r.home), '31');
    assert.ok(repeated?.type === 'move');
    assert.deepEqual(repeated.target, r.sea[0]);
    for (let i = 0; i < 4; i++) {
      const a = at(await advance(r.land[i], r.sea[i]), '31');
      assert.ok(a?.type === 'move');
      assert.deepEqual(a.target, r.sea[i + 1]);
    }
    const waiting = await advance(r.home, r.sea[4]);
    assert.ok(!at(waiting, '31'));
    const top = r.land.at(-1)!;
    const behind = ground(top).map((u, i) => (i < 3 ? u : { ...u, position: r.home }));
    const notYet = await advance(top, r.sea[4], { units: behind });
    assert.ok(!notYet.some(a => a.task?.source === '装甲下坡'));
    const launch = await advance(top, r.sea[4]);
    const landing = at(launch, '31') ?? at(await advance(r.foot, r.sea[4]), '31');
    assert.ok(landing?.type === 'move');
    assert.deepEqual(landing.target, r.sea[5]);
    assert.equal(at(launch, '21')?.task?.source, '装甲下坡');
    const ashore = await advance(r.foot, r.sea[5]);
    assert.equal(at(ashore, '31')?.task?.id, 'joint-raid');
    const hit = await advance(r.foot, r.stand, { buildings: [site(r.mine)] });
    assert.equal(at(hit, '31')?.type, 'attack');
    const blind = await advance(r.foot, r.stand, { manualUnits: ['32'] });
    assert.ok(!blind.some(a => a.type === 'attack'));
    assert.ok(!at(blind, '32'));
  });

test('cliffs, missing water and stuck ramps cannot turn into a direct order to the enemy mine', () => {
  const f = frame(west, 1);
  const rerouted = crossing(f, west, [west.sea[0]]);
  assert.ok(rerouted && distance(rerouted[0], west.sea[0]) >= 60);
  const cliffs = { ...terrain, elevations: terrain.elevations.map(z => (z > 200 ? 340 : z)) };
  assert.equal(crossing({ ...f, terrain: cliffs }, west, []), undefined);
  const orders = new Bot().onStep({ ...f, terrain: { ...terrain, waterHeight: null } });
  assert.ok(!orders.some(a => a.task?.id === 'joint-flank'));
  assert.equal(at(orders, '31')?.task?.id, 'joint-screen');
});

test('crest requires healthy missiles and an empty IFV, honors tower clusters and withdraws after armor loss', () => {
  const top = west.land.at(-1)!;
  const weak = ground(top).map((u, i) => (i < 3 ? u : { ...u, health: { current: 54, max: 100 } }));
  const towers = [site(west.foot, '902', '0x89AE48EA'), site(west.foot, '903', '0x89AE48EA')];
  const plan = new Director(() => {});
  const push = (time: number, patch: Partial<Snapshot> = {}) =>
    plan.step(frame(west, time, top, west.home, patch), false).actions;
  const downhill = (a: Action[]) => a.some(a => a.task?.source === '装甲下坡');
  assert.ok(!downhill(push(1, { units: weak })));
  assert.ok(
    !downhill(push(17000, { vehicles: armor(top).map(u => (u.kind === 'ifv' ? { ...u, weaponMode: '霰弹枪' } : u)) })),
  );
  assert.ok(!downhill(push(18000, { buildings: towers })));
  const bot = new Director(() => {});
  const wave = (t: number, patch: Partial<Snapshot> = {}) =>
    bot.step(frame(west, t, top, west.home, patch), false).actions;
  assert.ok(!downhill(wave(1)));
  assert.ok(!downhill(wave(15000)));
  assert.ok(downhill(wave(15001, { buildings: [site(west.foot)] })));
  const one = armor(top).slice(1);
  assert.ok(
    downhill(
      wave(16000, { vehicles: one, roster: { self: { id: 1, unitsComplete: false }, allies: [], enemies: [] } }),
    ),
  );
  assert.ok(wave(17000, { vehicles: one }).some(a => a.task?.source === '撤回高地补员'));
});

test('defend either mine from warriors, wait four seconds and keep damaged or manual armor out of the group', () => {
  const bot = new Director(() => {});
  const mine = { x: 1850, y: 1410, z: 210 };
  const warrior = {
    id: '701',
    playerId: 2,
    typeId: '0x0FB02C55',
    targetKind: 'infantry' as const,
    position: { x: 2180, y: 1410 },
    health,
  };
  const defend = bot.step(
    frame(west, 100, west.home, west.home, { structures: [{ kind: 'refinery', position: mine }], enemies: [warrior] }),
    false,
  );
  assert.ok(defend.defending);
  assert.equal(at(defend.actions, '31')?.task?.id, 'joint-guard');
  assert.ok(bot.step(frame(west, 4099), false).defending);
  assert.ok(!bot.step(frame(west, 4100), false).defending);
  const repair = (n: number, h: number, manualUnits: string[] = []) =>
    at(
      bot.step(
        frame(west, n, west.foot, west.home, {
          manualUnits,
          vehicles: [{ ...car('21', 'guardian', west.foot), health: { current: h, max: 100 } }],
        }),
        false,
      ).actions,
      '21',
    );
  assert.equal(repair(4200, 34)?.task?.id, 'joint-service');
  assert.equal(repair(4300, 80, ['21']), undefined);
  assert.equal(repair(4400, 84)?.task?.id, 'joint-service');
  assert.equal(repair(4500, 85)?.task?.id, 'joint-front');
});

test('joint fire keeps both cannons when in range, separates late feedback and rotates an undamaged target', () => {
  const bot = new Bot();
  const p = west.land.at(-1)!;
  const target = site({ x: p.x + 110, y: p.y });
  const attack = (t: number, rear = 0) =>
    bot.onStep(
      frame(west, t, p, west.home, {
        buildings: [target],
        vehicles: [car('21', 'guardian', p), car('22', 'guardian', { ...p, x: p.x - rear })],
      }),
    );
  const guns = attack(1);
  assert.equal(at(guns, '21')?.type, 'attack');
  assert.equal(at(guns, '22')?.type, 'attack');
  assert.equal(at(attack(2, 100), '22')?.type, 'set_mode');
  const action = at(guns, '21')!;
  bot.onCommandResult({ id: 'new', status: 'submitted', sequence: 2, action });
  bot.onCommandResult({ id: 'old', status: 'rejected', sequence: 1, action });
  assert.equal(at(attack(3), '21'), undefined);
  assert.equal(at(attack(5000), '21')?.type, 'attack');
  assert.notEqual(at(attack(12004), '21')?.type, 'attack');
  assert.equal(at(attack(16000), '21')?.type, 'attack');
});

test('sea cleanup sends ships and ACVs over water, lets the bomber hit a visible offshore mine and keeps infantry ashore', () => {
  const f = frame(west, 100, west.home, west.sea[2], {
    structures: [{ kind: 'airfield', position: location(west.home) }],
    buildings: [site(west.middle)],
    aircraft: [
      {
        id: '40',
        position: location(west.home),
        health,
        kind: 'vindicator',
        directAttack: true,
        canReturn: true,
        available: true,
      },
    ],
    actors: ['0x5AE534FC', '0x2E211A99'].map((typeId, i) => ({
      typeId,
      id: String(50 + i),
      position: location(west.sea[2]),
      health,
      abilities: [],
      available: true,
    })),
  });
  const orders = new Bot().onStep(f);
  assert.equal(at(orders, '40')?.type, 'attack');
  for (const id of ['31', '32', '50', '51']) {
    const a = at(orders, id);
    assert.ok(a?.type === 'move');
    assert.equal(terrainAt(f, a.target).surface, 'water');
  }
  for (const unit of f.units) {
    const a = at(orders, unit.id);
    assert.ok(a?.type === 'move' && terrainAt(f, a.target).surface === 'land');
  }
});

test('staggered opening holds a mine guard until armor arrives, and a distant yard alone cannot authorize landing', () => {
  const bot = new Bot();
  const top = west.land.at(-1)!;
  const early = bot.onStep(frame(west, 1, top, west.home, { vehicles: side(west.home) }));
  assert.equal(at(early, '31')?.task?.source, '护矿警戒');
  assert.equal(at(early, '32')?.task?.source, '侦察近岸');
  const approach = (now: number, point: Point, sighted = false) =>
    bot.onStep(
      frame(west, now, top, point, {
        vehicles: [...side(point), car('21', 'guardian', west.home)],
        buildings: [
          { ...site(west.enemy, '905', '0x356FA3A9'), constructionYard: true },
          ...(sighted ? [site(west.mine)] : []),
        ],
      }),
    );
  for (const [i, p] of west.sea.slice(0, 5).entries()) approach(i + 2, p);
  assert.equal(at(approach(16000, west.sea[4]), '31'), undefined);
  const raid = at(approach(17000, west.sea[4], true), '31');
  assert.ok(raid?.type === 'move');
  assert.deepEqual(raid.target, west.sea[5]);
});
