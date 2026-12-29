import { flatTerrain, recorded } from './fixtures';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createWorld, productionCount, WorldDiffer, type Snapshot, type World } from '@ra3-agent/sdk';
import { readFrame } from '../../runtime/src/adapters/bridge-adapter';
import { snapshotForBot } from '../../runtime/src/bot/actions';
import type { Snapshot as BridgeSnapshot } from '../../runtime/src/feed';
import { BotProcess } from '../../runtime/src/bot/process';

const position = { x: 0, y: 0, z: 12 };
const unit = {
  typeId: 'Peacekeeper',
  name: 'PK',
  observationId: 'seen',
  position,
  health: { current: 40, max: 80 },
  control: { instanceId: 'command', stance: 'guard' },
} as const;
const yard = {
  typeId: 'AlliedConstructionYard',
  instanceId: 'yard',
  name: 'Base',
  position,
  production: null,
  health: { current: 150, max: 200 },
};
const sample: BridgeSnapshot = {
  matchId: 'one',
  sequence: 1,
  capturedAt: new Date(1000).toISOString(),
  freshness: 'fresh',
  player: { id: 0, credits: null },
  unitCount: 2,
  units: [unit, { ...unit, observationId: 'other', control: undefined }],
  buildingCount: 1,
  buildings: [yard],
  mapBuildingCount: 1,
  mapBuildings: [{ ...yard, typeId: 'OilDerrick' }],
  allies: [
    { player: { id: 1, credits: null }, units: [unit], unitCount: 1, buildings: [yard], buildingCount: 1 },
    { player: { id: 2, credits: null }, units: [], unitCount: 0, buildings: [], buildingCount: 0 },
  ],
  enemies: [
    {
      playerId: 3,
      unitCount: 100,
      buildingCount: 18,
      units: [
        { ...unit, localVisibility: 'visible' },
        { ...unit, localVisibility: 'hidden' },
        { ...unit, localVisibility: 'unknown' },
        { ...unit, localVisibility: 'visible', containment: 'transported' },
      ],
      buildings: [
        { ...yard, localVisibility: 'visible' },
        { ...yard, localVisibility: 'hidden' },
      ],
    },
  ],
};

function capture(overrides: Partial<BridgeSnapshot> = {}, native = false, reserved: string[] = []): Snapshot {
  const snapshot = { ...sample, ...overrides };
  const frame = readFrame(
    {
      connection: 'connected',
      snapshot,
      sound: null,
      snapshotReason: null,
      status: {
        matchId: snapshot.matchId,
        gamePhase: 'in_match',
        snapshotState: 'fresh',
        source: native ? 'native' : 'demo',
        gameBuild: null,
        buildSupport: 'supported',
      },
    },
    1000,
    native,
    { matchId: snapshot.matchId, terrain: flatTerrain(400, 100) },
  );
  assert.ok(frame.world);
  return snapshotForBot({ frame, mode: 'observe', manualUnits: new Set(reserved) });
}

test('the native roster can briefly retain a dead unit after a loss', () => {
  const snapshot = capture({ units: [unit, { ...unit, health: { current: 0, max: 80 } }] }, true);
  assert.equal(productionCount(snapshot, 'peacekeeper').owned, 1);
  assert.equal(snapshot.roster?.self.unitCount, 2);
});

test('native production reads factory unlocks, unfinished costs and non-controllable products', () => {
  const factory = {
    ...yard,
    typeId: '0x8209C058',
    instanceId: 'factory',
    production: [],
    trainable: [{ typeId: '0x4068B3D7', name: 'ACV', cost: 750 }],
  };
  const locked = {
    ...yard,
    typeId: '0x61A093F6',
    production: [{ typeId: '0x8ECE261C', state: 'producing' as const, name: 'ore', progress: 30 }],
    trainable: [
      { typeId: '0x8209C058', name: 'factory', cost: 2000, structure: true, disabledReason: 'needs refinery' },
      { typeId: '0x8ECE261C', name: 'ore', cost: 2000, structure: true },
    ],
  };
  const s = capture(
    {
      buildings: [locked, factory],
      buildingCount: 2,
      units: [
        { ...unit, typeId: '0x4068B3D7', nativeId: 8 },
        { ...unit, typeId: '0xE1E9179B', nativeId: 9 },
      ],
    },
    true,
  );
  assert.equal(s.economy.complete, true);
  assert.equal(s.economy.remainingQueueCost, 1400);
  assert.deepEqual(s.yards[0].disabled, ['war_factory']);
  assert.equal(s.yards[0].costs.war_factory, 2000);
  assert.equal(s.structures[0].kind, 'war_factory');
  assert.equal(s.producers[0].costs.riptide, 750);
  assert.equal(s.units.length, 0);
  assert.equal(s.observedUnits.filter(u => u.ownership === 'local').length, 2);
  assert.equal(capture({ buildings: [{ ...factory, production: null }] }, true).economy.complete, false);
  assert.equal(capture({ buildings: [{ ...locked, trainable: [] }] }, true).economy.complete, false);
  assert.equal(
    capture(
      {
        buildings: [{ ...locked, production: [{ ...locked.production[0], state: 'ready_to_place', progress: null }] }],
      },
      true,
    ).economy.remainingQueueCost,
    0,
  );
});

test('World keeps zero-unit players, separates visibility from ownership and never reveals enemy totals', () => {
  const snapshot = capture();
  const world: World = createWorld(snapshot);
  assert.deepEqual(world.map, { terrain: snapshot.terrain });
  assert.equal(world.player(0), world.self);
  assert.equal(world.self.id, 0);
  assert.equal(world.self.units.count, 2);
  assert.equal(world.self.units.available.first?.control.id, 'command');
  assert.equal(world.self.units.available.first?.id, 'seen');
  assert.equal(world.self.mainBase?.id, 'yard');
  assert.equal(world.allies.players.length, 2);
  assert.equal(world.player(2)?.units.count, 0);
  assert.equal(world.player(2)?.unitsComplete, true);
  assert.equal(world.allies.units.count, 1);
  assert.equal(world.allies.units.available.exists, false);
  assert.equal(world.allies.buildings.count, 1);
  assert.equal(world.enemies.units.count, 1);
  assert.equal(world.enemies.units.first?.control, undefined);
  assert.equal(world.enemies.buildings.count, 1);
  assert.deepEqual(snapshot.roster?.enemies, [{ id: 3 }]);
  assert.equal(world.player(3)?.unitCount, undefined);
  assert.equal(world.neutral.buildings.first?.playerId, undefined);
  assert.equal(world.neutral.buildingsComplete, true);
  assert.equal(world.self.economy.credits, null);
});

test('missing and empty rosters differ, truncated details are not complete, matches share no player state', () => {
  const first = createWorld(capture({ unitCount: 101, buildingCount: 2, enemies: null, allies: undefined }));
  assert.equal(first.self.unitCount, 101);
  assert.equal(first.self.unitsComplete, false);
  assert.equal(first.self.buildingsComplete, false);
  assert.equal(first.allies.rosterKnown, false);
  assert.equal(first.enemies.rosterKnown, false);
  const next = createWorld(capture({ matchId: 'two', allies: [], enemies: [], buildings: [], buildingCount: 0 }));
  assert.equal(next.allies.rosterKnown, true);
  assert.equal(next.enemies.rosterKnown, true);
  assert.equal(next.player(2), undefined);
  assert.equal(next.self.mainBase, undefined);
  assert.equal(first.self.mainBase?.id, 'yard');
  assert.equal(next.game.matchId, 'two');
});

test('native control IDs are independent of observation IDs, containment and takeover prevent use', () => {
  const actor = { ...unit, nativeId: 42, nativeControl: { stance: 'guard' as const }, typeId: '0x139CBC97' };
  const input = {
    units: [actor, { ...actor, nativeId: 17, observationId: 'garrison', containment: 'garrisoned' as const }],
  };
  const world = createWorld(capture(input, true));
  assert.deepEqual(
    world.self.units.ofType('peacekeeper').available.map(u => u.control.id),
    ['42'],
  );
  assert.equal(world.self.units.items[1].control, undefined);
  assert.equal(createWorld(capture(input, true, ['42'])).self.units.available.exists, false);
});

test('only a newly observed completed demo job proves creation and production', () => {
  const differ = new WorldDiffer();
  differ.update(createWorld(capture()));
  const trained = { ...unit, observationId: 'trained-1', control: { ...unit.control, instanceId: 'trained-1' } };
  const next = { sequence: 2, units: [...sample.units, trained], unitCount: 3 };
  const changes = differ.update(createWorld(capture(next)));
  assert.deepEqual(
    changes.events.map(e => e.type),
    ['unit_appeared', 'unit_created', 'production_completed'],
  );
  assert.equal(capture(next, true).observedUnits[2].produced, undefined);
});

test('unlinked observations stay read-only with unknown identity, health, queue and player lists', () => {
  const unlinked: Snapshot = {
    matchId: 'partial',
    capturedAt: 0,
    sequence: 1,
    mode: 'observe',
    capabilities: { canControl: true, canTrain: false, canBuild: false },
    units: [{ id: 'unlinked', position, available: true, kind: 'peacekeeper' }],
    observedUnits: [
      { id: 'unlinked', typeId: 'Peacekeeper', position, ownership: 'local', contained: false },
      { position, ownership: 'ally', contained: false, playerId: 6 },
    ],
    buildings: [],
    enemies: [{ position }],
    yards: [],
    structures: [],
    producers: [{ id: 'p', queue: null, available: false, costs: {} }],
    economy: {
      credits: null,
      complete: false,
      remainingQueueCost: 0,
    },
  };
  const world = createWorld(unlinked);
  assert.equal(world.self.units.available.count, 0);
  assert.equal(world.self.units.damaged.exists, false);
  assert.equal(world.player(6)?.units.first?.healthPercentage, undefined);
  assert.equal(world.allies.rosterKnown, false);
  assert.equal(world.enemies.units.count, 0);
  assert.equal(world.self.production.producers[0].queue, null);
  assert.equal(world.self.mainBase, undefined);
  assert.equal(createWorld({ ...unlinked, observedUnits: [] }).self.units.count, 0);
});

test('chainable unit and building queries preserve snapshot values, health and type aliases', () => {
  const snapshot = capture();
  const copy = structuredClone(snapshot);
  const world = createWorld({
    ...snapshot,
    producers: [{ id: 'yard', queue: [], costs: {}, available: true }],
    capabilities: { ...snapshot.capabilities, canTrain: true },
  });
  assert.equal(world.self.units.ofType('0x139CBC97').damaged.take(1).first?.healthPercentage, 0.5);
  assert.equal(world.self.units.excludeType('peacekeeper').exists, false);
  assert.equal(world.self.buildings.ofType('construction_yard').available.damaged.first?.healthPercentage, 0.75);
  assert.equal(world.allies.buildings.available.exists, false);
  assert.equal(world.self.units.take(-1).count, 0);
  assert.ok(Object.isFrozen(world.self.units.items));
  assert.ok(Object.isFrozen(world.self.units.first!.position));
  assert.ok(!Object.isFrozen(snapshot.units[0].position));
  assert.deepEqual(snapshot, copy);
});

test('spatial queries ignore invalid coordinates, include the boundary and preserve ties', () => {
  const rows = [
    [3, 4],
    [0, 0],
    [-3, 4],
    [NaN, 2],
  ].map(([x, y], i) => ({
    ownership: 'local' as const,
    position: { x, y },
    id: String(i),
    contained: false,
  }));
  const units = createWorld({ ...capture(), observedUnits: rows }).self.units;
  assert.equal(units.closestTo(position)?.id, '1');
  assert.equal(units.furthestFrom({ position })?.id, '0');
  assert.deepEqual(
    units.sortedByDistance(position).map(u => u.id),
    ['1', '0', '2'],
  );
  assert.deepEqual(
    units.withinDistance(position, 5).map(u => u.id),
    ['0', '1', '2'],
  );
  assert.equal(units.withinDistance(position, 0).count, 1);
  assert.equal(units.withinDistance(position, -1).center, undefined);
  assert.equal(units.closestTo({ x: Infinity, y: 0 }), undefined);
  assert.equal(units.take(0).furthestFrom(position), undefined);
  assert.deepEqual(units.center, { x: 0, y: 8 / 3 });
  assert.equal(units.first?.id, '0');
});

test('SDK examples load in the worker and return action handles, not observation IDs', async () => {
  for (const [name, type] of [
    ['hello-bot', 'move'],
    ['custom-manager', 'set_stance'],
    ['allied-baseline', 'set_stance'],
  ]) {
    const worker = new BotProcess(resolve('examples', name, 'dist/bot.cjs'));
    try {
      const result = await worker.step({
        snapshot: capture(),
        results: [],
      });
      assert.ok(
        result.actions.some(action => action.type === type && 'unitId' in action && action.unitId === 'command'),
        name,
      );
    } finally {
      worker.end();
    }
  }
});

test('CLI replay uses the replacement enemy manager without guessing control IDs', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-world-'));
  try {
    const snapshot = capture();
    const unlinked: Snapshot = {
      ...snapshot,
      matchId: 'unlinked',
      roster: undefined,
      observedUnits: snapshot.observedUnits.map(({ controlId, ...row }) => ({ ...row, id: controlId ?? row.id })),
    };
    const file = resolve(dir, 'steps.jsonl');
    const defeated = capture({
      sequence: 2,
      enemies: [
        {
          playerId: 3,
          unitCount: 1,
          units: [{ ...unit, localVisibility: 'visible', health: { current: 0, max: 80 } }],
        },
      ],
    });
    assert.equal(createWorld(defeated).enemies.units.withinDistance(position, 250).count, 1);
    writeFileSync(
      file,
      [
        ...recorded({ snapshot, results: [] }),
        ...recorded({ snapshot: defeated, results: [] }),
        { type: 'match_end', reason: 'match_changed', matchId: snapshot.matchId, results: [] },
        ...recorded({ snapshot: unlinked, results: [] }),
      ]
        .map(row => JSON.stringify(row))
        .join('\n'),
    );
    const output = execFileSync(
      process.execPath,
      [resolve('runner/dist/cli.cjs'), resolve('examples/custom-manager/dist/bot.cjs'), '--replay', file],
      { encoding: 'utf8' },
    );
    const results = output
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    assert.deepEqual(
      results.map(row => row.matchId),
      ['one', 'one', 'unlinked'],
    );
    const hold = [{ type: 'set_stance', stance: 'hold_ground', unitId: 'command' }];
    assert.deepEqual(
      results.map(row => row.actions),
      [hold, [], []],
    );
  } finally {
    rmSync(dir, { recursive: true });
  }
});
