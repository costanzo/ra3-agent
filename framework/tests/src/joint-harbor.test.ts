import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gameObject, inspectSite, terrainAt, type Action, type Actor, type Snapshot } from '@ra3-agent/sdk';
import { Harbor } from '../../examples/allied-joint-offensive/src/harbor';
import Standard from '../../examples/allied-joint-offensive/src/bot';
import { battleSnapshot } from './fixtures';

const coast = { post: { x: 1570, y: 1138 }, dock: { x: 1570, y: 838 } };
const hp = { current: 100, max: 100 };
const yard = {
  id: '10',
  available: true,
  position: { x: 1390, y: 1588, z: 210 },
  costs: { AlliedNavalYard: 1000 },
  queue: [],
};
const factory = { id: '20', available: true, costs: { AlliedMiner: 1000 }, queue: [] };
const point = (x: number, y: number) => ({ x, y, z: 210 });
const miner = (id: string, position = point(1140, 1570)): Actor => ({
  id,
  typeId: gameObject('AlliedMiner')!.id,
  position,
  available: true,
  health: hp,
  abilities: [{ id: 'deploy', label: '部署', target: 'position' }],
});
const building = (id: string, template: string, position: Actor['position']) => ({
  id,
  typeId: gameObject(template)!.id,
  position,
  health: hp,
  ownership: 'local' as const,
  playerId: 1,
  constructionYard: template === 'AlliedConstructionYard',
});
const buildings = [
  building('10', 'AlliedConstructionYard', yard.position),
  building('20', 'AlliedWarFactory', point(1168, 1680)),
  building('30', 'AlliedRefinery', point(1759, 1486)),
  building('31', 'AlliedRefinery', point(1229, 1974)),
];
const outpost = { ...building('80', 'AlliedOutpost', point(coast.post.x, coast.post.y)), structureReady: true };
const unpacking = { ...outpost, structureReady: false };
const postControl = { id: outpost.id, typeId: outpost.typeId, canSell: true, repairing: false, available: true };
const terrain = {
  name: 'map_mp_2_rao1',
  width: 5300,
  height: 3800,
  step: 50,
  columns: 107,
  rows: 77,
  waterHeight: 200,
  elevations: Array.from({ length: 107 * 77 }, (_, i) => (Math.floor(i / 107) * 50 <= 1000 ? 160 : 210)),
  landmarks: {
    starts: [],
    oreNodes: [
      { x: 1102, y: 2102, angle: 0 },
      { x: 1886, y: 1359, angle: 0 },
    ],
  },
};
function frame(sequence: number, extra: Actor[] = [], update: Partial<Snapshot> = {}): Snapshot {
  const actors = [miner('40', point(1750, 1490)), miner('41', point(1220, 1980)), ...extra];
  return {
    source: 'native',
    mode: 'control',
    matchId: 'coast',
    sequence,
    capturedAt: sequence * 1000,
    capabilities: { canBuild: true, canControl: true, canTrain: true, moveTo: true },
    economy: { credits: 2000, remainingQueueCost: 0, complete: true },
    roster: { self: { id: 1, unitsComplete: true, buildingsComplete: true }, allies: [], enemies: [] },
    units: [],
    enemies: [],
    structures: [],
    yards: [yard],
    producers: [factory],
    buildings,
    constructionComplete: true,
    terrain,
    actors,
    observedUnits: actors.map(u => ({ ...u, playerId: 1, ownership: 'local', contained: false, controlId: u.id })),
    ...update,
  };
}

function start() {
  const h = new Harbor(() => {});
  const [train] = h.step(frame(1), coast, true);
  assert.ok(train?.type === 'train' && train.kind === 'AlliedMiner' && train.buildingId === factory.id);
  assert.equal(train.task?.priority, 86);
  assert.equal(h.reservingDock, true);
  h.feedback({ id: 'train', status: 'submitted', action: train, sequence: 1 });
  assert.deepEqual(h.step(frame(2, [], { producers: [{ ...factory, queue: ['AlliedMiner'] }] }), coast, true), []);
  return h;
}

test('harbor never uses a working, ambiguous or manually controlled miner', () => {
  const h = new Harbor(() => {});
  assert.deepEqual(h.step(frame(1, [], { roster: undefined }), coast, true), []);
  assert.deepEqual(
    h.step(frame(2, [], { economy: { credits: 1200, remainingQueueCost: 300, complete: true } }), coast, true),
    [],
  );
  assert.deepEqual(start().step(frame(3), coast, true), []);
  for (const snapshot of [
    frame(3, [miner('42'), miner('43')]),
    frame(3, [miner('42', point(1229, 1974))]),
    frame(3, [{ ...miner('42'), movement: { target: buildings[2].position, state: 'moving' } }]),
    frame(3, [miner('42')], { manualUnits: ['42'] }),
    frame(3, [miner('42')], { buildings: [...buildings, building('32', 'AlliedRefinery', point(1180, 1560))] }),
  ]) {
    const running = start();
    assert.deepEqual(running.step(snapshot, coast, true), []);
    assert.deepEqual(running.step(frame(4, [miner('42')]), coast, true), []);
  }
});

test('confirmation bridges a missed training queue, but a partial roster restarts the outpost check', () => {
  const h = new Harbor(() => {});
  const [train] = h.step(
    frame(1, [], { yards: [{ ...yard, clearance: 'researching', disabled: ['AlliedNavalYard'] }] }),
    coast,
    true,
  );
  assert.ok(train?.type === 'train' && train.kind === 'AlliedMiner');
  h.feedback({ id: 'buy', action: train, status: 'submitted' });
  h.feedback({ id: 'buy', action: train, status: 'confirmed' });
  const [move] = h.step(frame(2, [miner('42')]), coast, true);
  assert.ok(move?.type === 'move' && move.unitId === '42');
  h.feedback({ id: 'go', action: move, status: 'submitted' });
  const [deploy] = h.step(frame(3, [miner('42', outpost.position)]), coast, true);
  assert.ok(deploy?.type === 'use_ability');
  h.feedback({ id: 'deploy', action: deploy, status: 'submitted' });
  const post = { buildings: [...buildings, outpost] };
  assert.deepEqual(h.step(frame(4, [], post), coast, true), []);
  assert.deepEqual(h.step(frame(5, [], { ...post, roster: undefined }), coast, true), []);
  assert.deepEqual(h.step(frame(6, [], post), coast, true), []);
  assert.deepEqual(h.step(frame(7, [], post), coast, true), []);
  assert.equal(h.step(frame(8, [], post), coast, true)[0]?.type, 'build');
});

test('harbor directs the new control handle, tries a nearby shore if stuck and releases a changed handle', () => {
  const h = start();
  const fresh = (n: number, actor: Actor) => {
    const f = frame(n, [actor]);
    return { ...f, observedUnits: f.observedUnits.map(u => (u.id === actor.id ? { ...u, id: 'observed' } : u)) };
  };
  const [move] = h.step(fresh(3, miner('42')), coast, true);
  assert.ok(move?.type === 'move' && move.unitId === '42');
  h.feedback({ id: 'go', action: move, status: 'submitted' });
  const [retry] = h.step(fresh(4, { ...miner('42'), movement: { target: move.target, state: 'stuck' } }), coast, true);
  assert.ok(retry?.type === 'move' && retry.unitId === '42' && retry.target.x !== move.target.x);
  h.feedback({ id: 'retry', action: retry, status: 'submitted' });
  const destination = point(retry.target.x, retry.target.y);
  assert.deepEqual(h.step(fresh(5, miner('43', destination)), coast, true), []);
  assert.equal(h.reservingDock, false);
  assert.deepEqual(h.step(fresh(6, miner('42', destination)), coast, true), []);
});

test('harbor previews and skipped orders never spend, and an unknown training receipt needs queue evidence', () => {
  const h = new Harbor(() => {});
  assert.equal(h.step(frame(1, [], { mode: 'observe' }), coast, true)[0]?.type, 'train');
  const [skipped] = h.step(frame(2), coast, true);
  h.feedback({ id: 'skip', action: skipped, status: 'skipped' });
  const [train] = h.step(frame(3), coast, true);
  assert.equal(train?.type, 'train');
  h.feedback({ id: 'attempt', action: train, status: 'unknown' });
  assert.deepEqual(h.step(frame(4), coast, true), []);
  assert.deepEqual(h.step(frame(5, [miner('42')]), coast, true), []);
  assert.equal(h.step(frame(6, [], { matchId: 'next' }), coast, true)[0]?.type, 'train');
});

test('harbor verifies the replacement, pays the original yard once and moves off a rejected position', () => {
  const h = start();
  const submitted = (action: Action) => h.feedback({ id: action.type, action, status: 'submitted' });
  const [move] = h.step(frame(3, [miner('42')]), coast, true);
  assert.ok(move?.type === 'move' && move.unitId === '42');
  submitted(move);
  const at = point(1571, 1137);
  const [deploy] = h.step(frame(4, [miner('42', at)]), coast, true);
  assert.ok(deploy?.type === 'use_ability' && deploy.abilityId === 'deploy');
  assert.deepEqual(deploy.target, { type: 'position', ...at });
  submitted(deploy);
  const post = { buildings: [...buildings, outpost] };
  assert.deepEqual(h.step(frame(5, [miner('42', at)], post), coast, true), []);
  assert.deepEqual(h.step(frame(6, [], post), coast, true), []);
  assert.deepEqual(h.step(frame(7, [], post), coast, true), []);
  const [build] = h.step(frame(8, [], post), coast, true);
  assert.ok(
    build?.type === 'build' && build.kind === 'AlliedNavalYard' && build.buildingId === yard.id && !build.autoSite,
  );
  assert.equal(build.task?.priority, 87);
  h.feedback({ id: 'build', action: build, status: 'unknown' });
  assert.equal(h.reservingDock, false);
  assert.deepEqual(h.step(frame(9, [], post), coast, true), []);
  const ready = (n: number) =>
    frame(n, [], {
      ...post,
      yards: [{ ...yard, queue: [{ kind: 'AlliedNavalYard', ready: true }] }],
      economy: { credits: 0, remainingQueueCost: 0, complete: true },
    });
  const [first] = h.step(ready(10), coast, false);
  assert.ok(first?.type === 'place' && !first.autoSite);
  assert.equal(first.task?.priority, 96);
  assert.deepEqual(first.position, { ...coast.dock, z: terrain.waterHeight });
  h.feedback({ id: 'p1', action: first, status: 'rejected', sequence: 10 });
  const [second] = h.step(ready(11), coast, false);
  assert.ok(
    second?.type === 'place' &&
      Math.hypot(first.position.x - second.position.x, first.position.y - second.position.y) >= 60,
  );
  h.feedback({ id: 'p1', action: first, status: 'rejected', sequence: 10 });
  h.feedback({ id: 'p2', action: second, status: 'unknown', sequence: 11 });
  assert.deepEqual(h.step(ready(12), coast, true), []);
  assert.deepEqual(h.step(frame(13, [], post), coast, true), []);
});

const dockReady = { ...yard, queue: [{ kind: 'AlliedNavalYard', ready: true }] } as const;
function paid(n: number, changes: Partial<Snapshot> = {}) {
  return frame(n, [], {
    buildings: [...buildings, outpost],
    yards: [dockReady],
    economy: { credits: 0, remainingQueueCost: 0, complete: true },
    ...changes,
  });
}

test('a paid dock waits for the same post to activate, even on restart or after a long pause', () => {
  const messages: string[] = [];
  const h = new Harbor(line => messages.push(line));
  const pending = { buildings: [...buildings, unpacking], maintenance: [postControl] };
  assert.deepEqual(h.step(paid(1, pending), coast, false), []);
  assert.deepEqual(h.step(paid(120, pending), coast, false), []);
  assert.deepEqual(h.step(paid(121, { buildings: [...buildings, { ...outpost, id: '81' }] }), coast, false), []);
  assert.deepEqual(
    h.step(
      paid(122, { ...pending, buildings: [...buildings, { ...outpost, structureReady: undefined }] }),
      coast,
      false,
    ),
    [],
  );
  assert.deepEqual(h.step(paid(123, { maintenance: [] }), coast, false), []);
  assert.deepEqual(h.step(paid(124, { roster: undefined }), coast, false), []);
  assert.equal(messages.filter(line => line.includes('等待哨站')).length, 1);
  const [place] = h.step(paid(125, { maintenance: [postControl] }), coast, false);
  assert.ok(place?.type === 'place' && place.kind === 'AlliedNavalYard');
  assert.equal(h.reservingDock, false);
});

test('legacy snapshots require both an unpacking margin and the matching native control record', () => {
  const h = new Harbor(() => {});
  const legacy = {
    buildings: [...buildings, { ...outpost, structureReady: undefined }],
    maintenance: [{ ...postControl, available: false }],
  };
  assert.deepEqual(h.step(paid(1, legacy), coast, false), []);
  assert.deepEqual(h.step(paid(31, legacy), coast, false), []);
  assert.deepEqual(h.step(paid(32, { ...legacy, maintenance: undefined }), coast, false), []);
  assert.deepEqual(h.step(paid(33, { ...legacy, maintenance: [{ ...postControl, id: '81' }] }), coast, false), []);
  assert.equal(h.step(paid(34, legacy), coast, false)[0]?.type, 'place');
});

test('an alternate cannot bypass deployment after a rejection or an observation timeout', () => {
  for (const rejected of [true, false]) {
    const h = new Harbor(() => {});
    const [action] = h.step(paid(1), coast, false);
    assert.ok(action?.type === 'place');
    h.feedback({ id: 'initial', action, status: rejected ? 'rejected' : 'submitted' });
    if (!rejected) h.feedback({ id: 'initial', action, status: 'unknown', reason: 'observation_timeout' });
    for (const n of [5, 6, 60]) {
      assert.deepEqual(h.step(paid(n, { buildings: [...buildings, unpacking] }), coast, false), []);
    }
    const [alternate] = h.step(paid(61), coast, false);
    assert.ok(alternate?.type === 'place');
    assert.notDeepEqual(alternate.position, action.position);
  }
});

test('both shores fit two water-level placements inside a displaced outpost footprint', () => {
  // The west outpost in 56499cc9 stopped 19.54 units inland. A 120-unit square
  // overshoots the shoreline here even though the entire rotated dock fits.
  const shore = {
    ...terrain,
    elevations: terrain.elevations.map((_, i) => {
      const y = Math.floor(i / terrain.columns) * 50;
      if (y === 950) return 195;
      if (y === 2800) return 190;
      return y < 950 || y > 2800 ? 160 : 210;
    }),
  };
  for (const [side, center] of [
    [coast, point(1557.75, 1157.54)],
    [{ post: { x: 3561, y: 2608 }, dock: { x: 3561, y: 2908 } }, point(3561, 2588.46)],
  ] as const) {
    const h = new Harbor(() => {});
    const current = (n: number) =>
      paid(n, { terrain: shore, buildings: [...buildings, { ...outpost, position: center }] });
    const [first] = h.step(current(1), side, false);
    assert.ok(first?.type === 'place');
    h.feedback({ id: 'place', action: first, status: 'rejected' });
    const [second] = h.step(current(2), side, false);
    assert.ok(second?.type === 'place');
    assert.ok(Math.hypot(second.position.x - first.position.x, second.position.y - first.position.y) >= 60);
    for (const { position } of [first, second]) {
      assert.equal(position.z, shore.waterHeight);
      assert.equal(terrainAt(current(1), position).surface, 'water');
      assert.ok(Math.hypot(center.x - position.x, center.y - position.y) + 90 <= 390);
      assert.equal(
        inspectSite(current(1), center, 'AlliedNavalYard', position, {
          unitPositions: [{ x: position.x + 110, y: position.y }],
        }),
        'occupied',
      );
    }
  }
});

test('an observed placement timeout only retries the same paid order once after stable complete samples', () => {
  const h = new Harbor(() => {});
  const [action] = h.step(paid(1), coast, false);
  assert.ok(action?.type === 'place');
  h.feedback({ id: 'first', sequence: 1, action, status: 'submitted' });
  const timeout = { status: 'unknown', reason: 'observation_timeout' } as const;
  h.feedback({ id: 'stale', action, ...timeout });
  assert.deepEqual(h.step(paid(2), coast, true), []);
  assert.deepEqual(h.step(paid(4), coast, true), []);
  h.feedback({ id: 'first', sequence: 1, action, ...timeout });
  assert.deepEqual(h.step(paid(5), coast, true), []);
  assert.deepEqual(h.step(paid(6, { constructionComplete: false }), coast, true), []);
  assert.deepEqual(h.step(paid(7), coast, true), []);
  assert.deepEqual(h.step(paid(8, { yards: [{ ...dockReady, available: false }] }), coast, true), []);
  const [alternate] = h.step(paid(9), coast, false);
  assert.ok(alternate?.type === 'place' && alternate.buildingId === action.buildingId);
  assert.ok(Math.hypot(alternate.position.x - action.position.x, alternate.position.y - action.position.y) >= 60);
  h.feedback({ id: 'skipped', action: alternate, status: 'skipped' });
  const [retry] = h.step(paid(10), coast, false);
  assert.ok(retry?.type === 'place');
  assert.deepEqual(retry.position, alternate.position);
  h.feedback({ id: 'second', action: retry, status: 'submitted' });
  h.feedback({ id: 'second', action: retry, ...timeout });
  assert.deepEqual(h.step(paid(14), coast, true), []);
  assert.deepEqual(h.step(paid(20), coast, true), []);
  assert.equal(h.reservingDock, false);
});

test('no blind replacement after missing submission, queue change, or late dock observation', () => {
  const rows = (id: string) => [
    {
      ...buildings[0],
      productionQueue: [
        { id, typeId: gameObject('AlliedNavalYard')!.id, name: null, progress: 100, state: 'ready_to_place' as const },
      ],
    },
    ...buildings.slice(1),
    outpost,
  ];
  const original = { buildings: rows('original') };
  for (const change of [
    undefined,
    { yards: [yard] },
    { buildings: rows('replacement') },
    { structures: [{ kind: 'AlliedNavalYard', position: point(1570, 838) }] },
  ] as const) {
    const h = new Harbor(() => {});
    const [action] = h.step(paid(1, original), coast, false);
    assert.ok(action?.type === 'place');
    if (change) h.feedback({ id: 'first', action, status: 'submitted' });
    h.feedback({ id: 'first', action, status: 'unknown', reason: 'observation_timeout' });
    assert.deepEqual(h.step(paid(5, original), coast, true), []);
    assert.deepEqual(h.step(paid(6, { ...original, ...change }), coast, true), []);
    assert.deepEqual(h.step(paid(8, original), coast, true), []);
  }
});

test('an existing coastal outpost can finish a paid dock, or wait for reliable funds without ordering a miner', () => {
  const known = { buildings: [...buildings, outpost] };
  const paid = frame(1, [], {
    ...known,
    yards: [{ ...yard, queue: [{ kind: 'AlliedNavalYard', ready: true }] }],
    economy: { credits: 0, remainingQueueCost: 0, complete: true },
  });
  const afterRestart = new Harbor(() => {});
  const [place] = afterRestart.step(paid, coast, false);
  assert.ok(place?.type === 'place' && place.kind === 'AlliedNavalYard');
  afterRestart.feedback({ id: 'placed', action: place, status: 'unknown' });
  assert.deepEqual(afterRestart.step({ ...paid, sequence: 2 }, coast, true), []);
  const saved = new Harbor(() => {});
  assert.deepEqual(saved.step(frame(1, [], known), coast, true), []);
  assert.deepEqual(
    saved.step(
      frame(100, [], { ...known, economy: { credits: 1200, remainingQueueCost: 201, complete: true } }),
      coast,
      true,
    ),
    [],
  );
  assert.equal(saved.reservingDock, true);
  const [build] = saved.step(frame(101, [], known), coast, true);
  assert.ok(build?.type === 'build' && build.kind === 'AlliedNavalYard');
});

test('an injured outpost or blocked water releases the dock budget until a safe site reopens', () => {
  const h = new Harbor(() => {});
  const known = { buildings: [...buildings, outpost] };
  const poor = { economy: { credits: 900, remainingQueueCost: 0, complete: true } };
  const hurt = { buildings: [...buildings, { ...outpost, health: { ...hp, current: 50 } }] };
  const blocked = { terrain: { ...terrain, waterHeight: 0 } };
  assert.deepEqual(h.step(frame(1, [], hurt), coast, true), []);
  assert.equal(h.reservingDock, false);
  assert.deepEqual(h.step(frame(2, [], known), coast, true), []);
  assert.deepEqual(h.step(frame(4, [], { ...known, ...poor }), coast, true), []);
  assert.equal(h.reservingDock, true);
  assert.deepEqual(h.step(frame(5, [], { ...known, ...blocked }), coast, true), []);
  assert.equal(h.reservingDock, false);
  assert.equal(h.step(frame(6, [], known), coast, true)[0]?.type, 'build');
});

test('the standard bot opens the sea production line and trains a destroyer after two observed trips at both mines', () => {
  const standard = new Standard();
  const kinds = ['barracks', 'power_plant', 'power_plant', 'refinery', 'refinery', 'war_factory', 'airfield'] as const;
  const army = { position: yard.position, health: hp, available: true, directAttack: true };
  const oreNodes = buildings.slice(2).map(b => ({ x: b.position.x + 180, y: b.position.y, angle: Math.PI }));
  const step = (n: number, actor?: Actor, update: Partial<Snapshot> = {}) => {
    const f = frame(n, actor ? [actor] : [], update);
    const combat = battleSnapshot({
      ...f,
      terrain: { ...terrain, landmarks: { starts: [], oreNodes } },
      structures: [...kinds.map(kind => ({ kind, position: yard.position })), ...f.structures],
      economy: { ...f.economy, power: { generated: 250, consumed: 200 } },
      units: (['javelin', 'javelin', 'javelin', 'peacekeeper', 'peacekeeper'] as const).map((kind, i) => ({
        ...army,
        kind,
        id: String(100 + i),
      })),
      vehicles: (['guardian', 'guardian', 'ifv', 'riptide', 'riptide'] as const).map((kind, i) => ({
        ...army,
        kind,
        id: String(200 + i),
      })),
    });
    const trucks = f.observedUnits.map((u, i) => ({ ...u, position: n % 2 && oreNodes[i] ? oreNodes[i] : u.position }));
    const snapshot = { ...combat, observedUnits: [...combat.observedUnits, ...trucks] };
    const proposals = standard
      .onStep(snapshot)
      .filter(a => a.task?.id.startsWith('harbor-') || (a.type === 'train' && a.buildingId === '90'));
    assert.ok(proposals.length <= 1);
    const action = proposals[0];
    if (action) standard.onCommandResult({ id: 'command-' + n, action, sequence: n, status: 'submitted' });
    return action;
  };
  for (let n = 1; n < 5; n++) assert.equal(step(n), undefined);
  const train = step(5);
  assert.ok(train?.type === 'train' && train.kind === 'AlliedMiner');
  assert.equal(step(6, undefined, { producers: [{ ...factory, queue: ['AlliedMiner'] }] }), undefined);
  const move = step(7, miner('42'));
  assert.ok(move?.type === 'move' && move.unitId === '42');
  const deploy = step(8, miner('42', point(move.target.x, move.target.y)));
  assert.ok(deploy?.type === 'use_ability' && deploy.abilityId === 'deploy' && deploy.unitId === '42');
  const post = { buildings: [...buildings, unpacking], yards: [{ ...yard, costs: { AlliedNavalYard: 1300 } }] };
  const cash = (credits: number) => ({ credits, remainingQueueCost: 0, complete: true });
  assert.equal(step(9, undefined, post), undefined);
  assert.equal(step(10, undefined, post), undefined);
  assert.equal(step(11, undefined, { ...post, economy: cash(1299) }), undefined);
  const build = step(12, undefined, { ...post, economy: cash(1300) });
  assert.ok(build?.type === 'build' && build.kind === 'AlliedNavalYard' && build.buildingId === yard.id);
  const queue = (ready: boolean): Partial<Snapshot> => ({
    ...post,
    yards: [{ ...yard, queue: [{ kind: 'AlliedNavalYard', ready }] }],
    economy: cash(0),
  });
  assert.equal(step(13, undefined, queue(false)), undefined);
  // Match adc72082: full health from the start, but both previous attempts were too early.
  assert.equal(step(33, undefined, queue(true)), undefined);
  assert.equal(step(38, undefined, queue(true)), undefined);
  const active = [...buildings, outpost];
  const place = step(39, undefined, { ...queue(true), buildings: active });
  assert.ok(place?.type === 'place' && place.kind === 'AlliedNavalYard' && place.buildingId === yard.id);
  const naval: Partial<Snapshot> = {
    buildings: [...active, building('90', 'AlliedNavalYard', place.position)],
    structures: [{ kind: 'AlliedNavalYard', position: place.position }],
    producers: [
      factory,
      {
        id: '90',
        available: true,
        costs: { AlliedAntiNavyShipTech1: 1500, AlliedAntiAirShip: 900, AlliedAntiNavalScout: 750 },
        queue: [],
      },
    ],
  };
  const ship = step(40, undefined, naval);
  assert.ok(ship?.type === 'train' && ship.kind === 'AlliedAntiNavyShipTech1');
});
