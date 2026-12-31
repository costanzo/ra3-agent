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
import { clearance } from '../../examples/allied-infantry-rush/src/movement';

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

for (const r of routes)
  test(
    'a pair offshore finishes the crossing after infantry loss and checks the beach before raiding · ' + r.name,
    () => {
      const bot = new Bot();
      const wave = (now: number, point: Point, patch: Partial<Snapshot> = {}) =>
        bot.onStep(frame(r, now, r.home, point, { units: ground(r.home).slice(0, 4), ...patch }));
      for (const [i, point] of r.sea.slice(0, 3).entries()) wave(i + 1, point, { units: ground(r.home) });
      const continuing = at(wave(4000, r.sea[3]), '31');
      assert.ok(continuing?.type === 'move');
      assert.deepEqual(continuing.target, r.sea[4]);
      const miner = {
        id: '256',
        typeId: '0x92CDE50F',
        targetKind: 'vehicle' as const,
        playerId: 2,
        position: r.mine,
        health,
      };
      const exposed = { enemies: [miner] };
      const beach = r.sea[4];
      const waiting = wave(5000, beach, {
        ...exposed,
        vehicles: [car('31', 'riptide', beach), car('32', 'riptide', r.sea[3])],
      });
      assert.equal(at(waiting, '31'), undefined);
      assert.equal(at(wave(6000, beach, exposed), '31'), undefined);
      assert.equal(at(wave(7900, beach, exposed), '31'), undefined);
      assert.equal(at(wave(8000, beach), '31'), undefined);
      assert.equal(
        at(wave(8100, beach, { enemies: [miner, { ...miner, id: '257', typeId: '0xCEB7DA1F' }] }), '31'),
        undefined,
      );
      assert.equal(
        at(
          wave(8200, beach, { ...exposed, roster: { self: { id: 1, unitsComplete: false }, allies: [], enemies: [] } }),
          '31',
        ),
        undefined,
      );
      const landing = at(wave(8300, beach, exposed), '31');
      assert.ok(landing?.type === 'move');
      assert.deepEqual(landing.target, r.sea[5]);
      const manual = wave(8400, beach, { ...exposed, manualUnits: ['32'] });
      assert.equal(at(manual, '32'), undefined);
      assert.ok(!manual.some(a => a.task?.source === '登陆袭矿'));
    },
  );

test('a captured observation post does not mask an offshore base during cleanup', () => {
  const p = west.land.at(-1)!;
  const post = site({ x: p.x - 100, y: p.y }, '224', '0xAE378830');
  const fleet = new Director(() => {});
  const cleanup = fleet.step(frame(west, 2, p, west.sea[2], { buildings: [post, site(west.middle)] }), false);
  assert.ok(cleanup.naval);
  assert.ok(cleanup.actions.some(a => a.task?.source === '坡脚警戒'));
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

for (const r of routes)
  test('the screen waits for local armor on each ridge leg and regroups after a confirmed loss · ' + r.name, () => {
    const plan = new Director(() => {});
    const [foot, crest, ridge, next] = r.land;
    let time = 0;
    const march = (p: Point, vehicles: Vehicle[], complete = true) =>
      plan.step(
        frame(r, ++time, p, r.home, {
          vehicles,
          roster: { self: { id: 1, unitsComplete: complete }, allies: [], enemies: [{ id: 2 }] },
        }),
        false,
      ).actions;
    const near = (orders: Action[], point: Point, id = '11') => {
      const move = at(orders, id);
      assert.ok(move?.type === 'move' && distance(move.target, point) < 60);
    };
    near(march(foot, []), crest);
    near(march(crest, []), crest);
    near(march(crest, [car('21', 'guardian', r.home), ...armor(crest).slice(1)]), crest);
    const assembled = march(crest, armor(crest));
    near(assembled, ridge);
    near(assembled, ridge, '21');
    near(march(ridge, [car('21', 'guardian', crest), ...armor(ridge).slice(1)]), ridge);
    near(march(ridge, armor(ridge)), next);
    const survivors = armor(next).slice(1);
    near(march(next, survivors, false), next);
    const retreat = march(next, survivors);
    near(retreat, crest);
    assert.equal(at(retreat, '11')?.task?.source, '撤回高地补员');
    near(march(crest, armor(crest)), ridge);
  });

test('a captured observation post cannot pin the tanks or distract them from nearby infantry', () => {
  const bot = new Director(() => {});
  const tank = { x: 2573, y: 2018 };
  const buildings = [site({ x: 2638, y: 1896 }, '224', '0xAE378830')];
  const step = (now: number, enemies: Snapshot['enemies']) =>
    bot.step(
      frame(west, now, west.land.at(-1), west.home, {
        buildings,
        vehicles: [car('21', 'guardian', tank), ...armor(west.home).slice(1)],
        enemies,
      }),
      false,
    ).actions;
  const march = step(1, []);
  assert.equal(at(march, '21')?.type, 'move');
  assert.ok(!march.some(a => a.type === 'attack' && a.targetId === '224'));
  const threat = {
    id: '555',
    playerId: 2,
    typeId: '0x7D0549DD',
    position: { x: 2650, y: 2018 },
    targetKind: 'infantry' as const,
    health,
  };
  const move = at(step(2, [threat]), '21');
  assert.ok(move?.type === 'move' && move.mode === 'force' && move.target.x > threat.position.x);
  const fire = at(step(3, [{ ...threat, weaponMode: '掘地' }]), '21');
  assert.ok(fire?.type === 'attack' && fire.targetId === threat.id);
});

const lane = (x = 0, y = 0) => ({ x: 2500 + x, y: 2100 + y });
const guardian = { ...car('21', 'guardian', lane()), facing: 0 };
const infantry = (id = '901', position = lane(100), typeId = '0x0FB02C55') => ({
  id,
  position,
  typeId,
  playerId: 2,
  targetKind: 'infantry' as const,
  health,
});
const encounter = (time: number, patch: Partial<Snapshot> = {}) =>
  frame(west, time, lane(), west.home, { units: [], vehicles: [guardian], enemies: [infantry()], ...patch });
const rush = (bot: Bot, time: number, patch: Partial<Snapshot> = {}) => {
  const f = encounter(time, patch);
  const action = at(bot.onStep(f), guardian.id);
  if (action && 'unitId' in action) assert.equal(unitActionReason(f, action), undefined);
  return action;
};

test('the ridge encounter leads through the tankbuster and the warrior behind it, even in painter mode', () => {
  const position = { x: 3004.31, y: 1746.86 };
  const enemies = [
    infantry('608', { x: 3042.51, y: 1663.28 }),
    infantry('622', { x: 3079.9, y: 1673.86 }, '0x7D0549DD'),
    infantry('624', { x: 3123.26, y: 1687.68 }, '0x7D0549DD'),
    infantry('625', { x: 3088.92, y: 1657.41 }),
  ];
  for (const alternateMode of [false, true]) {
    const vehicles = [{ ...guardian, position, facing: -0.896, alternateMode }];
    const a = rush(new Bot(), 4350, { vehicles, enemies });
    assert.ok(a?.type === 'move' && a.mode === 'force' && a.task?.id === 'joint-crush');
    assert.ok(clearance(position, a.target, enemies[1].position) < 5);
    assert.ok(clearance(position, a.target, enemies[3].position) < 1);
    assert.ok(distance(position, a.target) > distance(position, enemies[3].position) + 50);
  }
});

test('both spawns defend the mine with one pass per lane and keep a second gun when only one target appears', () => {
  for (const r of routes) {
    const p = r.home;
    const vehicles = [car('21', 'guardian', p), car('22', 'guardian', { ...p, y: p.y + 90 })];
    const enemies = vehicles.map((v, i) => infantry(String(901 + i), { ...v.position, x: p.x + 95 }));
    const actions = (n: number) => new Bot().onStep(frame(r, 1, p, p, { vehicles, enemies: enemies.slice(0, n) }));
    const one = actions(1);
    assert.equal(at(one, '21')?.task?.id, 'joint-crush');
    assert.equal(at(one, '22')?.type, 'attack');
    const two = actions(2);
    for (const v of vehicles) {
      const a = at(two, v.id);
      assert.ok(a?.type === 'move' && a.mode === 'force' && a.target.y === v.position.y);
    }
  }
});

test('only healthy, controllable guardians charge visible crushable infantry on clear ground', () => {
  const enemy = infantry();
  const blocked: Partial<Snapshot>[] = [
    { manualUnits: ['21'] },
    { capabilities: { ...encounter(1).capabilities, moveTo: false } },
    { terrain: { ...terrain, name: 'snow' } },
    { terrain: { ...terrain, waterHeight: null } },
    ...[185, 340].map(z => ({
      terrain: { ...terrain, elevations: terrain.elevations.map((v, i) => (i % 54 === 26 ? z : v)) },
    })),
    { buildings: [site(lane(130))] },
    { vehicles: [guardian, car('22', 'ifv', lane(65))] },
    { enemies: [enemy, { ...infantry('902', lane(210), '0xCEB7DA1F'), targetKind: 'vehicle' }] },
    { roster: { self: { id: 1 }, allies: [{ id: 2 }], enemies: [] } },
    ...[{ shrunk: true }, { facing: Math.PI }, { health: { current: 49, max: 100 } }, { available: false }].map(v => ({
      vehicles: [{ ...guardian, ...v }],
    })),
    ...[
      { typeId: 'SovietHeavyAntiVehicleInfantry' },
      { typeId: 'AlliedCommandoTech1' },
      { typeId: '0xDDACA5DD' },
      { typeId: '0x7D0549DD', weaponMode: '掘地' },
      { typeId: 'unknown' },
      { targetable: false },
      { position: lane(161) },
      { health: { current: 0, max: 100 } },
      { airborne: true },
      { overWater: true },
      { submerged: true },
      { playerId: 1 },
    ].map(t => ({ enemies: [{ ...enemy, ...t }] })),
  ];
  for (const patch of blocked)
    assert.notEqual(rush(new Bot(), 1, patch)?.task?.id, 'joint-crush', JSON.stringify(patch));
  const bot = new Bot();
  const tower = site(lane(405), '971', '0x89AE48EA');
  assert.equal(rush(bot, 1, { buildings: [tower] })?.type, 'attack');
  assert.equal(rush(bot, 2)?.type, 'attack');
  assert.equal(rush(bot, 3, { buildings: [{ ...tower, health: { current: 0, max: 100 } }] })?.task?.id, 'joint-crush');
});

test('receipt tracking protects a moving tank through contact, then returns control to fire and repairs', () => {
  const bot = new Bot();
  const action = rush(bot, 100)!;
  assert.ok(action.type === 'move' && action.mode === 'force');
  bot.onCommandResult({ id: 'run', sequence: 100, action, status: 'unknown' });
  bot.onCommandResult({ id: 'run', sequence: 100, action, status: 'confirmed' });
  bot.onCommandResult({ id: 'late', sequence: 99, action, status: 'rejected' });
  const movement = { state: 'moving' as const, mode: action.mode, target: action.target };
  const moving = (x: number) => ({ ...guardian, movement, position: lane(x) });
  assert.equal(rush(bot, 200, { vehicles: [moving(8)] }), undefined);
  assert.equal(rush(bot, 1350, { vehicles: [moving(104)], enemies: [] }), undefined);
  assert.equal(rush(bot, 1700, { vehicles: [moving(132)] })?.type, 'attack');
  assert.equal(rush(bot, 1800)?.type, 'attack');
  assert.equal(rush(bot, 4000)?.task?.id, 'joint-crush');
  bot.onCommandResult({ id: 'next', sequence: 4000, action, status: 'submitted' });
  assert.equal(
    rush(bot, 4200, { vehicles: [{ ...moving(16), health: { current: 30, max: 100 } }] })?.task?.id,
    'joint-service',
  );
});

test('a lost target cancels the pass even when stop has to wait, and a refused stop releases the gun', () => {
  const bot = new Bot();
  const action = rush(bot, 1)!;
  assert.ok(action.type === 'move' && action.mode === 'force');
  bot.onCommandResult({ id: 'run', action, status: 'submitted' });
  const u = { ...guardian, movement: { state: 'moving' as const, mode: action.mode, target: action.target } };
  assert.equal(rush(bot, 100, { vehicles: [{ ...u, available: false }], enemies: [] }), undefined);
  const stop = rush(bot, 200, { vehicles: [u] })!;
  assert.equal(stop.type, 'stop');
  bot.onCommandResult({ id: 'stop', action: stop, status: 'skipped' });
  assert.equal(rush(bot, 300, { vehicles: [u] })?.type, 'stop');
  bot.onCommandResult({ id: 'stop', action: stop, status: 'rejected' });
  assert.equal(rush(bot, 400, { vehicles: [u] })?.type, 'attack');
});

test('the second guardian covers the pass until the first clears the infantry', () => {
  const bot = new Bot();
  const support = car('22', 'guardian', lane(0, 80));
  const action = rush(bot, 1, { vehicles: [guardian, support] })!;
  assert.ok(action.type === 'move' && action.mode === 'force');
  bot.onCommandResult({ id: 'run', action, status: 'confirmed' });
  const pair = (time: number, x: number) =>
    bot.onStep(
      encounter(time, {
        vehicles: [
          support,
          {
            ...guardian,
            position: lane(x),
            movement: {
              state: x >= 130 ? 'arrived' : 'moving',
              mode: 'force',
              target: action.target,
            },
          },
        ],
      }),
    );
  for (const [time, x] of [
    [500, 40],
    [1000, 80],
    [1400, 112],
    [1800, 144],
  ])
    assert.equal(at(pair(time, x), '22')?.type, 'attack');
});

test('an active pass yields to a newly visible tank, a stalled move or an explicit takeover', () => {
  for (const reason of ['danger', 'stuck', 'manual']) {
    const bot = new Bot();
    const action = rush(bot, 1)!;
    assert.ok(action.type === 'move' && action.mode === 'force');
    bot.onCommandResult({ id: 'run', action, status: 'submitted' });
    const vehicles: Vehicle[] = [
      {
        ...guardian,
        position: lane(35),
        movement: {
          state: reason === 'stuck' ? 'stuck' : 'moving',
          mode: 'force',
          target: action.target,
        },
      },
    ];
    const enemies = [infantry(), { ...infantry('902', lane(195), '0x52BFE9C5'), targetKind: 'vehicle' as const }];
    const result = rush(bot, 400, { vehicles, enemies, manualUnits: reason === 'manual' ? ['21'] : [] });
    assert.equal(result?.type, reason === 'manual' ? undefined : reason === 'stuck' ? 'attack' : 'stop');
  }
});

test('unselected moves can compete again while a denied or exhausted route cannot starve normal attacks', () => {
  for (const status of ['rejected', 'skipped'] as const) {
    const bot = new Bot();
    const action = rush(bot, 1)!;
    bot.onCommandResult({ id: 'busy', action, status: 'skipped', retryable: true });
    assert.equal(rush(bot, 100)?.task?.id, 'joint-crush');
    bot.onCommandResult({ id: 'no', action, status, retryable: false });
    assert.equal(rush(bot, 200)?.type, 'attack');
    assert.equal(rush(bot, 6200)?.type, 'attack');
    assert.equal(rush(bot, 6400, { enemies: [infantry('902', lane(90, 90))] })?.task?.id, 'joint-crush');
  }
});

test('the rear guardian respects painter reload and does not designate lone infantry during cooldown', () => {
  const bot = new Bot();
  const front = car('22', 'guardian', lane(100));
  const action = rush(bot, 100, { enemies: [], buildings: [site(lane(210))], vehicles: [guardian, front] })!;
  assert.ok(action.type === 'set_mode' && action.alternate);
  bot.onCommandResult({ id: 'switch', action, status: 'confirmed' });
  const vehicles = [{ ...guardian, alternateMode: true }];
  const enemies = [infantry('901', lane(180))];
  const wait = rush(bot, 700, { vehicles, enemies });
  assert.ok(!wait || wait.type === 'move');
  assert.equal(rush(bot, 800, { vehicles })?.task?.id, 'joint-crush');
  const restore = rush(bot, 2300, { vehicles, enemies });
  assert.ok(restore?.type === 'set_mode' && !restore.alternate);
});
