import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import {
  AlliedHarvestMonitor,
  createWorld,
  elevationAt,
  inspectSite,
  mapBounds,
  MapManager,
  mapToWorld,
  opening,
  PathManager,
  placementCandidates,
  refinerySite,
  ResourceManager,
  terrainAt,
  validTerrain,
  worldToMap,
  type Action,
  type CommandResult,
  type Location,
  type Snapshot,
  type Structure,
  type Terrain,
} from '@ra3-agent/sdk';
import { BridgeClient } from '../../runtime/src/bridge-client';
import { BotProcess } from '../../runtime/src/bot/process';
import { toIntent } from '../../runtime/src/bot/actions';
import { CommandExecutor } from '../../runtime/src/core/command-executor';
import type { ReadyFrame } from '../../runtime/src/core/contracts';

// Reproduce the observed opening on map_mp_2_rao1 using only a synthetic flat patch and two nearby mines.
const origin = { x: 1388.04675, y: 1581.80176, z: 210 };
const mine = { x: 1886.5569, y: 1359.0632, angle: 2.3561945 };
const other = { x: 1101.6685, y: 2101.5254, angle: -0.7853982 };
const terrain: Terrain = {
  name: 'fixture',
  step: 40,
  width: 2400,
  height: 2400,
  columns: 61,
  rows: 61,
  waterHeight: 200,
  elevations: Array(61 * 61).fill(210),
  landmarks: {
    starts: [
      { x: 1390, y: 1588, slot: 1 },
      { x: 300, y: 300, slot: 2 },
    ],
    oreNodes: [mine, other],
  },
};
const yard = {
  id: '237',
  available: true,
  position: origin,
  costs: { power_plant: 800, barracks: 500, refinery: 2000 },
  queue: [],
};
const base: Snapshot = {
  source: 'native',
  matchId: 'test',
  sequence: 1,
  capturedAt: 100,
  mode: 'control',
  terrain,
  capabilities: { canBuild: true, canTrain: false, canControl: false },
  units: [],
  observedUnits: [],
  enemies: [],
  buildings: [{ ownership: 'local', constructionYard: true, typeId: '0x61A093F6', position: origin, id: '237' }],
  structures: [],
  constructionComplete: true,
  producers: [],
  yards: [yard],
  economy: {
    credits: 10000,
    complete: true,
    remainingQueueCost: 0,
  },
};
const power = { id: 'power', kind: 'power_plant' } as const;
const ready = { ...yard, queue: [{ kind: power.kind, ready: true }] };

function frame(s: Snapshot): ReadyFrame {
  return {
    matchId: s.matchId,
    canBuild: true,
    canTrain: false,
    canControl: false,
    world: {
      matchId: s.matchId,
      sequence: s.sequence,
      capturedAt: s.capturedAt,
      soldiers: new Map(),
      visibleEnemies: [],
      buildings: s.buildings.map(b => ({ ...b, typeId: b.typeId! })),
      terrain: s.terrain,
      production: {
        complete: true,
        producers: new Map(),
        credits: s.economy.credits,
        remainingQueueCost: 0,
      },
      construction: {
        complete: s.constructionComplete!,
        owned: s.structures,
        yards: new Map(
          s.yards.map(y => [y.id, { id: y.id, queue: y.queue, position: origin, costs: new Map([[power.kind, 800]]) }]),
        ),
      },
    },
  };
}

test('map conversions round-trip with a clamped edge and unknown or missing terrain', () => {
  const t = {
    ...terrain,
    width: 50,
    height: 40,
    columns: 3,
    rows: 2,
    elevations: [0, 40, 50, 40, 80, 90],
    waterHeight: 30,
    landmarks: undefined,
  };
  assert.ok(validTerrain(t));
  assert.ok(!validTerrain({ ...t, step: 0 }));
  assert.equal(elevationAt(t, { x: 45, y: 20 }), 65);
  assert.equal(elevationAt(t, { x: 50, y: 40 }), 90);
  assert.equal(elevationAt(t, { x: 51, y: 0 }), undefined);
  assert.deepEqual(terrainAt({ terrain: t }, { x: 0, y: 0 }), { z: 0, surface: 'water' });
  assert.deepEqual(terrainAt({ terrain: t }, { x: 51, y: 0 }), { z: undefined, surface: 'unknown' });
  assert.deepEqual(terrainAt({ terrain: { ...t, waterHeight: null } }, { x: 45, y: 20 }), {
    z: 65,
    surface: 'unknown',
  });
  const bounds = mapBounds({ terrain: t })!;
  assert.deepEqual(bounds, { x: 0, y: 0, width: 50, height: 40 });
  assert.deepEqual(worldToMap(bounds, { x: 50, y: 40 }), { x: 1, y: 0 });
  const p = { x: 45, y: 20 };
  assert.deepEqual(mapToWorld(bounds, worldToMap(bounds, p)), p);
  assert.deepEqual(terrainAt({}, p), { z: undefined, surface: 'unknown' });
  assert.equal(mapBounds({}), undefined);
});

test('ground movement takes the ramp when the direct route crosses a cliff', () => {
  const cliff: Terrain = {
    name: 'cliff',
    width: 600,
    height: 400,
    step: 20,
    columns: 31,
    rows: 21,
    waterHeight: 200,
    elevations: Array.from({ length: 31 * 21 }, (_, i) => {
      const x = (i % 31) * 20;
      const y = Math.floor(i / 31) * 20;
      if (y < 280) return x >= 240 && x <= 360 ? 280 : 210;
      return 210 + Math.max(0, 70 - Math.abs(300 - x) * 0.5);
    }),
  };
  const map = new MapManager();
  const path = new PathManager(() => map);
  map.onFrame(createWorld({ ...base, terrain: cliff }));
  const from = { x: 160, y: 160 };
  const goal = { x: 460, y: 160 };
  assert.deepEqual(path.nextStep(from, goal), { state: 'move', target: { x: 160, y: 260 } });
  assert.deepEqual(path.nextGroundStep(from, goal), { state: 'move', target: { x: 160, y: 260 } });
  assert.deepEqual(path.nextGroundStep(from, goal, { origin: from, radius: 120 }), { state: 'unreachable' });
  assert.deepEqual(map.at(from), { z: 210, surface: 'land' });

  map.onFrame(createWorld({ ...base, terrain: { ...cliff, waterHeight: 290 } }));
  assert.deepEqual(path.nextGroundStep(from, goal), { state: 'unreachable' });
  map.onFrame(createWorld({ ...base, terrain: { ...cliff, elevations: cliff.elevations.map(() => 210) } }));
  assert.deepEqual(path.nextGroundStep(from, goal), { state: 'move', target: { x: 260, y: 160 } });
  map.onFrame(createWorld({ ...base, terrain: undefined }));
  assert.deepEqual(path.nextStep(from, goal), { state: 'move', target: goal });
  assert.deepEqual(path.nextGroundStep(from, goal), { state: 'move', target: goal });
});

test('Bridge shares terrain requests across polls, discards an old native map in demo and clears on exit', async t => {
  let current: string | null = 'one';
  let release!: () => void;
  let requests = 0;
  const old = new Promise<void>(resolve => {
    release = resolve;
  });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/status'))
      return Response.json({
        source: current === 'one' ? 'native' : 'demo',
        matchId: current,
        gamePhase: current ? 'in_match' : 'menu',
      });
    if (url.endsWith('/map')) {
      const matchId = current;
      requests++;
      if (matchId === 'one') await old;
      return Response.json({ matchId, terrain });
    }
    return Response.json({});
  });
  let next!: () => void;
  const poll = () =>
    new Promise<void>(resolve => {
      next = resolve;
    });
  const client = new BridgeClient(() => next());
  try {
    const first = poll();
    client.start();
    await first;
    const stale = client.getMatchMap('one');
    current = 'two';
    await poll();
    release();
    assert.equal(await stale, null);
    assert.deepEqual(await client.getMatchMap('two'), { matchId: 'two', terrain, preview: null });
    await poll();
    assert.equal(client.matchMap?.matchId, 'two');
    assert.equal(requests, 2);
    current = null;
    await poll();
    assert.equal(client.matchMap, undefined);
  } finally {
    release();
    client.stop();
  }
});

test('resource queries separate possible spawns, allies, known threats and ore from neutral tech', () => {
  const manager = new ResourceManager();
  manager.onFrame(createWorld(base));
  assert.equal(manager.resources.enemyStarts?.[0].evidence, 'possible');
  assert.equal(manager.expansions(origin)?.[0].reachability, 'unknown');
  assert.equal(manager.expansions(origin)?.[0].node.x, mine.x);
  manager.onFrame(
    createWorld({
      ...base,
      enemies: [{ position: refinerySite(mine) }],
      observedUnits: [{ ownership: 'enemy', contained: false, position: refinerySite(mine) }],
      buildings: [...base.buildings, { ...base.buildings[0], position: { x: 300, y: 300 }, ownership: 'ally' }],
    }),
  );
  assert.equal(manager.resources.enemyStarts?.length, 0);
  assert.equal(manager.resources.allies.length, 1);
  assert.equal(manager.expansions(origin)?.[0].node.x, other.x);
  manager.onFrame(createWorld({ ...base, terrain: { ...terrain, waterHeight: 220 } }));
  assert.equal(manager.expansions(origin)?.[0].reachability, 'unreachable');
  manager.onFrame(createWorld({ ...base, terrain: undefined }));
  assert.equal(manager.resources.oreNodes, undefined);
  assert.equal(manager.expansions(origin), undefined);
});

test('automatic refinery sites require one unambiguous ore axis', () => {
  const point = { ...refinerySite(mine), z: 210 };
  const opposite = { x: 2 * point.x - mine.x, y: 2 * point.y - mine.y, angle: mine.angle + Math.PI };
  const ambiguous = { ...base, terrain: { ...terrain, landmarks: { starts: [], oreNodes: [mine, opposite] } } };
  assert.equal(inspectSite(base, origin, 'refinery', point), undefined);
  assert.equal(inspectSite(ambiguous, origin, 'refinery', point), 'no_ore');
  assert.ok(placementCandidates(ambiguous, origin, 'refinery').every(p => p.reason === 'no_ore'));
});

function harvestFrame(sequence: number, position = refinerySite(mine), overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    ...base,
    sequence,
    capturedAt: sequence * 500,
    buildings: [
      { ...base.buildings[0], id: '245', typeId: '0x8ECE261C', constructionYard: false, position: refinerySite(mine) },
    ],
    observedUnits: [{ id: '246', typeId: '0x2A196E71', ownership: 'local', contained: false, position }],
    ...overrides,
  };
}

test('only flags the center after an ore visit, separates a sustained stay from entry and ignores duplicate frames', () => {
  const monitor = new AlliedHarvestMonitor();
  const observe = (n: number, pos = refinerySite(mine)) => monitor.observe(harvestFrame(n, pos));
  assert.deepEqual(observe(1), []);
  assert.deepEqual(observe(2, mine), []);
  assert.deepEqual(observe(3, { ...refinerySite(mine), x: refinerySite(mine).x + 30 }), []);
  assert.deepEqual(observe(4), [{ truckId: '246', refineryId: '245', reason: 'center_entry' }]);
  assert.deepEqual(observe(4), []);
  assert.deepEqual(observe(20), []); // capture gap resets the observation timer
  for (let i = 21; i < 30; ++i) assert.deepEqual(observe(i), []);
  assert.deepEqual(observe(30), [{ truckId: '246', refineryId: '245', reason: 'center_hold' }]);
  assert.deepEqual(observe(31), []);
  assert.deepEqual(
    observe(32, { x: -1, y: 500 }).map(w => w.reason),
    ['outside_map'],
  );
  assert.deepEqual(observe(33, { x: -2, y: 500 }), []);
});

test('a missing truck, manual takeover, rebuilding or a match boundary cannot carry an old return into a new one', () => {
  for (const overrides of [
    { observedUnits: [] },
    { manualUnits: ['246'] },
    { matchId: 'next' },
    { buildings: [{ ...harvestFrame(1).buildings[0], id: 'new' }] },
  ]) {
    const monitor = new AlliedHarvestMonitor();
    monitor.observe(harvestFrame(1, mine));
    assert.deepEqual(monitor.observe(harvestFrame(2, undefined, overrides)), []);
    assert.deepEqual(monitor.observe(harvestFrame(3)), []);
  }
});

test('placement checks full footprint, mine pairing, steep ground, reservations and latest occupancy', () => {
  const sites = placementCandidates(base, origin, power.kind);
  const point = sites.find(p => !p.reason)!.position;
  assert.equal(sites[0].reason, 'ore_conflict');
  assert.equal(inspectSite(base, origin, 'refinery', point), 'no_ore');
  assert.equal(
    inspectSite(base, origin, power.kind, point, { reserved: [{ position: point, kind: 'barracks' }] }),
    'reserved',
  );
  assert.equal(inspectSite({ ...base, terrain: undefined }, origin, power.kind, point), 'unknown');
  assert.equal(inspectSite({ ...base, terrain: { ...terrain, waterHeight: 220 } }, origin, power.kind, point), 'water');
  const slope = {
    ...terrain,
    elevations: terrain.elevations.map((z, i) => ((i % terrain.columns) * terrain.step > point.x + 40 ? z + 60 : z)),
  };
  assert.equal(elevationAt(slope, point), point.z);
  assert.equal(inspectSite({ ...base, terrain: slope }, origin, power.kind, point), 'slope');
  assert.equal(inspectSite(base, origin, power.kind, { ...point, x: 2300 }), 'range');
  const request: Action = { type: 'place', kind: power.kind, position: point, buildingId: yard.id, autoSite: true };
  const before = { ...base, yards: [ready] };
  assert.ok(toIntent(request, before, frame(before), 'test'));
  assert.equal(
    toIntent(
      request,
      before,
      frame({
        ...before,
        sequence: 2,
        buildings: [...before.buildings, { ...before.buildings[0], position: { ...point, x: point.x + 100 } }],
      }),
      'test',
    ),
    undefined,
  );
});

test('a lingering placement queue cannot become the second refinery order', () => {
  const kind = 'refinery' as const;
  const order = opening([{ id: 'ore', kind, count: 2 }]);
  const pending = { ...yard, queue: [{ kind, ready: true }] };
  const place = order.onStep({ ...base, sequence: 406, yards: [pending] });
  assert.ok(place?.type === 'place');
  order.onCommandResult({ id: 'first', action: place, status: 'confirmed' });
  const placed = { ...base, structures: [{ kind, position: place.position }] };
  for (const [index, isReady] of [false, true].entries()) {
    const current = { ...yard, queue: [{ kind, ready: isReady }] };
    assert.equal(order.onStep({ ...placed, sequence: 407 + index, yards: [current] }), undefined);
    assert.equal(order.status.state, 'waiting_for_queue');
    assert.equal(order.status.number, 2);
  }
  const build = order.onStep({ ...placed, sequence: 409 });
  assert.ok(build?.type === 'build' && build.kind === kind);
  assert.notDeepEqual(build.position, place.position);
  assert.equal(order.onStep({ ...placed, sequence: 410, yards: [pending] })?.type, 'place');
});

test('placement queue ownership is limited to the original yard and match', () => {
  const order = opening([{ ...power, count: 2 }]);
  const first = order.onStep({ ...base, yards: [ready] });
  assert.ok(first?.type === 'place');
  const placed = { ...base, structures: [{ kind: power.kind, position: first.position }] };
  assert.equal(order.onStep({ ...placed, sequence: 2, yards: [ready] }), undefined);
  const second = order.onStep({ ...placed, sequence: 3, yards: [{ ...ready, id: 'other' }, ready] });
  assert.ok(second?.type === 'place' && second.buildingId === 'other');
  assert.equal(order.onStep({ ...placed, matchId: 'new', yards: [ready] })?.type, 'place');
});

test('two power plants require two distinct sites, complete new observations and independent placement confirmation', async () => {
  const order = opening([{ ...power, count: 2 }]);
  const one = {
    kind: power.kind,
    position: placementCandidates(base, origin, power.kind).find(c => !c.reason)!.position,
  };
  const s = { ...base, structures: [one], yards: [ready] };
  const action = order.onStep(s)!;
  assert.ok(action.type === 'place');
  assert.equal(order.status.number, 2);
  assert.notDeepEqual(action.position, one.position);
  let f = frame(s);
  const intent = toIntent(action, s, f, 'test')!;
  const updates: string[] = [];
  const commands = new CommandExecutor(
    async () => ({ kind: 'submitted' }),
    () => f.world,
    () => 100,
    (_, u) => updates.push(u.state),
  );
  assert.ok(commands.dispatch(intent, f));
  await setImmediate();
  f = frame({ ...s, sequence: 2, yards: [yard] });
  commands.reconcile();
  assert.equal(order.onStep({ ...s, sequence: 2, yards: [yard] }), undefined);
  assert.equal(order.status.reason, 'queue_disappeared');
  const both = { ...s, sequence: 3, structures: [one, { kind: power.kind, position: action.position }] };
  f = frame({ ...both, constructionComplete: false });
  commands.reconcile();
  assert.deepEqual(updates, ['sending', 'submitted']);
  assert.equal(order.onStep({ ...both, constructionComplete: false }), undefined);
  assert.equal(order.status.state, 'waiting_for_snapshot');
  f = frame({ ...both, sequence: 4 });
  commands.reconcile();
  assert.equal(updates.at(-1), 'confirmed');
  order.onStep({ ...both, sequence: 4 });
  assert.equal(order.status.state, 'complete');
});

test('build order handles prerequisites, interruption, cancellation, manual control and missing yard', () => {
  const order = opening([power, { id: 'ore', kind: 'refinery', requires: ['power'] }]);
  assert.throws(() => opening([power, power]));
  assert.throws(() => opening([{ ...power, requires: ['missing'] }]));
  order.cancel('power');
  assert.equal(order.onStep(base), undefined);
  assert.equal(order.status.state, 'waiting_for_prerequisite');
  order.resume('power');
  for (const [i, yards] of [[], [{ ...yard, available: false }]].entries()) {
    assert.equal(order.onStep({ ...base, sequence: i + 2, yards }), undefined);
    assert.equal(order.status.state, 'waiting_for_yard');
  }
  assert.equal(
    order.onStep({ ...base, sequence: 4, economy: { ...base.economy, credits: 800, remainingQueueCost: 1 } }),
    undefined,
  );
  assert.equal(order.status.state, 'waiting_for_funds');
  const action = order.onStep({ ...base, sequence: 5 })!;
  assert.equal(action.type, 'build');
  order.onCommandResult({ id: 'a', status: 'unknown', action });
  assert.equal(order.onStep({ ...base, sequence: 6 }), undefined);
  assert.equal(order.status.state, 'unknown');
  order.onCommandResult({ id: 'a', status: 'confirmed', action });
  assert.equal(order.onStep({ ...base, sequence: 7, yards: [ready] })?.type, 'place');
  assert.equal(order.onStep({ ...base, matchId: 'new', terrain: undefined }), undefined);
  assert.equal(order.status.state, 'no_site');
});

test('explicit rejection permits at most two alternate sites and never repeats the same point', () => {
  const order = opening([power]);
  const seen = new Set<string>();
  for (let sequence = 1; sequence <= 3; sequence++) {
    const action = order.onStep({ ...base, sequence, yards: [ready] });
    assert.ok(action?.type === 'place');
    seen.add(JSON.stringify(action.position));
    order.onCommandResult({ id: String(sequence), status: 'rejected', action });
  }
  assert.equal(seen.size, 3);
  assert.equal(order.onStep({ ...base, sequence: 4, yards: [ready] }), undefined);
  assert.equal(order.status.state, 'rejected');
});

test('manual placement accepts the actual site, waits out the old queue and never rebuilds on cancellation', () => {
  const order = opening([{ id: 'ore', kind: 'refinery', manualPlacement: true }]);
  const build = order.onStep(base);
  assert.ok(build?.type === 'build');
  const queued = { ...yard, queue: [{ kind: 'refinery' as const, ready: true }] };
  const otherSite = placementCandidates(base, origin, 'refinery').find(
    c => !c.reason && Math.hypot(c.position.x - build.position.x, c.position.y - build.position.y) > 100,
  )!;
  const structures = [{ kind: 'refinery' as const, position: otherSite.position }];
  for (const sequence of [2, 3]) {
    assert.equal(order.onStep({ ...base, terrain: undefined, sequence, yards: [queued] }), undefined);
    assert.equal(order.status.state, 'waiting_for_placement');
  }
  assert.equal(order.onStep({ ...base, sequence: 4 }), undefined);
  assert.equal(order.status.reason, 'queue_disappeared');
  assert.equal(order.onStep({ ...base, sequence: 5, structures, constructionComplete: false }), undefined);
  assert.equal(order.status.state, 'waiting_for_snapshot');
  assert.equal(order.onStep({ ...base, sequence: 6, structures, yards: [queued] }), undefined);
  assert.equal(order.status.reason, 'placement_observed');
  assert.equal(order.onStep({ ...base, sequence: 7, structures }), undefined);
  assert.equal(order.status.state, 'complete');
  assert.equal(order.onStep({ ...base, matchId: 'new' })?.type, 'build');
  assert.equal(opening([{ id: 'auto', kind: 'refinery' }]).onStep({ ...base, yards: [queued] })?.type, 'place');
});

test('native baseline places both refineries and rebuilds a loss without reusing a pending order', async () => {
  const bot = new BotProcess(resolve('examples/allied-baseline/dist/bot.cjs'));
  const structures: Snapshot['structures'][number][] = [
    { kind: 'power_plant', position: { x: 1148, y: 1582, z: 210 } },
    { kind: 'barracks', position: { x: 1388, y: 1342, z: 210 } },
  ];
  let sequence = 0;
  const step = (queue: Snapshot['yards'][number]['queue'], results: CommandResult[] = []) =>
    bot.step({
      snapshot: {
        ...base,
        structures,
        sequence: ++sequence,
        capturedAt: 100 * sequence,
        yards: [{ ...yard, queue }],
        economy: { ...base.economy, power: { generated: 200, consumed: 95 } },
      },
      results,
    });
  try {
    const ready = [{ kind: 'refinery' as const, ready: true }];
    async function placeRefinery(id: string) {
      const build = (await step([])).actions[0];
      assert.ok(build?.type === 'build' && build.kind === 'refinery');
      assert.deepEqual((await step([{ kind: 'refinery', ready: false }])).actions, []);
      const decision = await step(ready);
      assert.equal(decision.manualPlacement, undefined);
      const action = decision.actions[0];
      assert.ok(action?.type === 'place' && action.kind === 'refinery' && action.autoSite);
      assert.equal(action.buildingId, yard.id);
      assert.deepEqual(action.position, build.position);
      assert.deepEqual((await step(ready, [{ id, action, status: 'submitted' }])).actions, []);
      structures.push({ kind: 'refinery', position: action.position });
      assert.deepEqual((await step(ready, [{ id, action, status: 'confirmed' }])).actions, []);
      return action.position;
    }
    const first = await placeRefinery('first');
    const second = await placeRefinery('second');
    assert.notDeepEqual(first, second);
    structures.push({ kind: 'war_factory', position: { x: 1670, y: 1760, z: 210 } });
    await step([]);
    structures.splice(2, 1);
    assert.deepEqual(await placeRefinery('replacement'), first);
  } finally {
    bot.end();
  }
});

test('demo allied-baseline completes the six opening actions from one static terrain record', async () => {
  const bot = new BotProcess(resolve('examples/allied-baseline/dist/bot.cjs'));
  let sequence = 0;
  const structures: { kind: Structure; position: Location }[] = [];
  const step = async (queue: Snapshot['yards'][number]['queue']) => {
    sequence++;
    const result = await bot.step({
      snapshot: {
        ...base,
        source: 'demo',
        sequence,
        capturedAt: 100 * sequence,
        structures,
        terrain: sequence === 1 ? terrain : undefined,
        yards: [{ ...yard, queue }],
      },
      reuseTerrain: sequence > 1,
      results: [],
    });
    return result.actions[0];
  };
  try {
    for (const kind of ['power_plant', 'barracks', 'refinery'] as const) {
      const build = await step([]);
      assert.ok(build.type === 'build' && build.kind === kind);
      assert.equal(await step([{ kind, ready: false }]), undefined);
      const place = await step([{ kind, ready: true }]);
      assert.ok(place.type === 'place' && place.kind === kind);
      assert.deepEqual(place.position, build.position);
      structures.push({ kind, position: place.position });
    }
    assert.ok(Math.hypot(structures[2].position.x - 1759.278, structures[2].position.y - 1486.342) < 0.01);
    assert.equal(await step([]), undefined);
  } finally {
    bot.end();
  }
});

test('naval yards require water while land buildings reject the same site', () => {
  const water = { ...base, terrain: { ...terrain, waterHeight: 220, landmarks: undefined } };
  const land = { ...base, terrain: { ...terrain, landmarks: undefined } };
  const point = { ...origin, x: origin.x + 300 };
  for (const kind of ['AlliedNavalYard', 'SovietNavalYard'] as const) {
    assert.equal(inspectSite(water, origin, kind, point), undefined);
    assert.equal(inspectSite(land, origin, kind, point), 'land');
    assert.ok(placementCandidates(water, origin, kind).some(site => !site.reason));
  }
  assert.equal(inspectSite(water, origin, 'power_plant', point), 'water');
});
