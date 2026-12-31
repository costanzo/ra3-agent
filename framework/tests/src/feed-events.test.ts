import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from '@ra3-agent/sdk';
import { readFrame } from '../../runtime/src/adapters/bridge-adapter';
import { snapshotForBot } from '../../runtime/src/bot/actions';
import { applyFeedEvent } from '../../runtime/src/feed-events';
import type { Snapshot } from '../../runtime/src/feed';

const unit = { typeId: 'tank', name: '坦克', position: { x: 1, y: 2, z: 0 } };
const building = { ...unit, typeId: 'yard', name: '建造场', health: null, production: null };
const snapshot: Snapshot = {
  matchId: 'first',
  sequence: 3,
  capturedAt: new Date(5000).toISOString(),
  freshness: 'fresh',
  player: { id: 1, credits: 20 },
  unitCount: 2,
  units: [
    { ...unit, nativeId: 1 },
    { ...unit, nativeId: 2 },
  ],
  unitRoster: [],
  buildings: [building],
  mapBuildings: [building],
  allies: [{ player: { id: 2, credits: 100 }, units: [unit], unitCount: 1 }],
  enemies: [{ playerId: 3, unitCount: 1, units: [unit], buildings: [building] }],
};
const status = {
  source: 'native',
  gamePhase: 'in_match',
  gameBuild: 'build',
  buildSupport: 'supported',
  snapshotState: 'fresh',
  matchId: snapshot.matchId,
};
const sound = { state: 'unavailable', reason: 'audio_not_ready' };
const init = { status, sound, snapshot, snapshotReason: null, mapReady: true };
const delta = {
  matchId: snapshot.matchId,
  baseSequence: 3,
  sequence: 5,
  capturedAt: new Date(5200).toISOString(),
  freshness: 'fresh',
};

test('an outpost becomes ready at full health across stream deltas without granting commands or exposing other sides', () => {
  const post = {
    ...building,
    instanceId: '326',
    typeId: '0x0C3040FF',
    health: { current: 2000, max: 2000 },
    structureReady: false,
  };
  const base = applyFeedEvent(undefined, 'init', {
    ...init,
    snapshot: {
      ...snapshot,
      buildings: [post],
      mapBuildings: [post],
      allies: [{ ...snapshot.allies![0], buildings: [post] }],
      enemies: [{ ...snapshot.enemies![0], buildings: [{ ...post, localVisibility: 'visible' }] }],
    },
  });
  const active = applyFeedEvent(base, 'snapshot_delta', {
    delta: { ...delta, buildings: [{ ...post, structureReady: true }] },
  });
  const legacy = applyFeedEvent(active, 'snapshot_delta', {
    delta: { ...delta, baseSequence: 5, sequence: 6, buildings: [building] },
  });
  for (const [feed, expected] of [
    [base, false],
    [active, true],
    [legacy, undefined],
  ] as const) {
    const frame = readFrame(feed, 5200, true);
    assert.ok(frame.world);
    const input = snapshotForBot({ frame, mode: 'observe' });
    assert.equal(input.buildings.length, 4);
    assert.equal(input.buildings[0].structureReady, expected);
    assert.ok(input.buildings.slice(1).every(b => !Object.hasOwn(b, 'structureReady')));
    const local = createWorld(input).self.buildings.first!;
    assert.equal(local.structureReady, expected);
    assert.equal(local.available, false);
  }
});

test('stream deltas retain exact order and clear unavailable values without changing the baseline', () => {
  const base = applyFeedEvent(undefined, 'init', init);
  const moved = { ...unit, position: { x: 17, y: 4, z: 10 } };
  const next = applyFeedEvent(base, 'snapshot_delta', {
    status: { ...status, localPlayerCredits: 0 },
    delta: {
      ...delta,
      credits: 0,
      units: [1, moved],
      buildings: [],
      buildingCount: 0,
      unitRoster: null,
      allies: [
        { base: 0, credits: null },
        { player: { id: 8, credits: 10 }, units: [], unitCount: 0 },
      ],
      enemies: [{ base: 0, units: [moved], buildings: [0] }],
    },
  });
  assert.equal(next.snapshot?.units[0], snapshot.units[1]);
  assert.equal(next.snapshot?.units[1], moved);
  assert.equal(next.snapshot?.player.credits, 0);
  assert.deepEqual(next.snapshot?.buildings, []);
  assert.equal(next.snapshot?.mapBuildings, snapshot.mapBuildings);
  assert.ok(!Object.hasOwn(next.snapshot!, 'unitRoster'));
  assert.equal(next.snapshot?.allies?.[0].player.credits, null);
  assert.equal(next.snapshot?.allies?.[1].player.id, 8);
  assert.equal(next.snapshot?.enemies?.[0].buildings?.[0], building);
  assert.equal(next.snapshot?.enemies?.[0].units[0], moved);
  assert.equal(snapshot.units.length, 2);
  assert.equal(snapshot.player.credits, 20);
  const lost = applyFeedEvent(next, 'snapshot_delta', {
    delta: { ...delta, baseSequence: 5, sequence: 6, allies: null, enemies: [] },
  });
  assert.equal(lost.snapshot?.allies, null);
  assert.deepEqual(lost.snapshot?.enemies, []);
});

test('tick, stale, boundary and reconnect have distinct effects on the cached frame', () => {
  const base = applyFeedEvent(undefined, 'init', init);
  const tick = applyFeedEvent(base, 'tick', { delta });
  assert.equal(tick.snapshot?.units, snapshot.units);
  assert.equal(tick.snapshot?.sequence, 5);
  const stale = applyFeedEvent(tick, 'snapshot_stale', { status: { ...status, snapshotState: 'stale' } });
  assert.equal(stale.snapshot?.freshness, 'stale');
  assert.equal(stale.snapshot?.sequence, 5);
  assert.equal(tick.snapshot?.freshness, 'fresh');
  const menu = applyFeedEvent(stale, 'match_end', {
    status: { ...status, gamePhase: 'menu', snapshotState: 'pending', matchId: null },
  });
  assert.equal(menu.snapshot, null);
  assert.equal(menu.mapReady, false);
  const waiting = applyFeedEvent(menu, 'init', {
    ...init,
    snapshot: null,
    snapshotReason: 'capture_unavailable',
    status: { ...status, snapshotState: 'pending', matchId: 'second' },
    mapReady: false,
  });
  assert.equal(waiting.snapshotReason, 'capture_unavailable');
  assert.equal(applyFeedEvent(waiting, 'init', init).snapshot, snapshot);
});

test('missing baselines, invalid indices, rollback and cross-match events force a full resync', () => {
  const base = applyFeedEvent(undefined, 'init', init);
  assert.throws(() => applyFeedEvent(undefined, 'status', init));
  assert.throws(() => applyFeedEvent(base, 'init', { ...init, status: undefined }));
  assert.throws(() => applyFeedEvent(base, 'init', { ...init, snapshot: { ...snapshot, matchId: 'other' } }));
  assert.throws(() => applyFeedEvent(base, 'snapshot_delta', { snapshot, delta }));
  assert.throws(() => applyFeedEvent(base, 'match_end', {}));
  assert.throws(() => applyFeedEvent(base, 'snapshot_stale', { status }));
  assert.throws(() => applyFeedEvent(base, 'status', { status: { ...status, gamePhase: 'other' } }));
  for (const bad of [
    { baseSequence: 1 },
    { sequence: 2 },
    { matchId: 'other' },
    { units: [2] },
    { units: [-1] },
    { enemies: [{ base: 1 }] },
    { allies: [{ base: 0, units: [3] }] },
    { capturedAt: 'bad' },
  ]) {
    assert.throws(() => applyFeedEvent(base, 'snapshot_delta', { delta: { ...delta, ...bad } }));
  }
});
