import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, evacuate, gameObject, unitActionReason } from '@ra3-agent/sdk';
import { readFrame, sendIntent } from '../../runtime/src/adapters/bridge-adapter';
import { snapshotForBot, toIntent, validAction } from '../../runtime/src/bot/actions';
import { BotManager } from '../../runtime/src/bot/manager';
import { CommandExecutor } from '../../runtime/src/core/command-executor';
import type { Intent } from '../../runtime/src/core/contracts';
import { UnitRoleManager } from '../../runtime/src/core/managers/unit-role-manager';
import type { Feed, Snapshot as Sample } from '../../runtime/src/feed';

const matchId = 'evacuation';
const position = { x: 100, y: 200, z: 0 };
const health = { current: 90, max: 100 };
const action = { type: 'evacuate', unitId: '11' } as const;
const fail = async () => assert.fail('unexpected command');

function native(containment: 'transported' | 'garrisoned' = 'transported') {
  const units: Sample['units'] = [11, 12].map(nativeId => ({
    name: '乘员',
    typeId: gameObject('peacekeeper')!.id,
    nativeId,
    observationId: String(nativeId),
    containment,
    unloadContainerId: 30,
    position,
    health,
  }));
  if (containment === 'transported')
    units.push({
      nativeId: 30,
      name: '载具',
      typeId: gameObject('riptide')!.id,
      position,
      health,
      nativeControl: { abilities: [{ id: 'unload', target: 'none', label: '卸载乘员' }] },
    });
  const feed: Extract<Feed, { connection: 'connected' }> = {
    connection: 'connected',
    snapshotReason: null,
    sound: null,
    status: {
      gamePhase: 'in_match',
      matchId,
      source: 'native',
      buildSupport: 'supported',
      gameBuild: null,
      snapshotState: 'fresh',
    },
    snapshot: {
      matchId,
      sequence: 1,
      capturedAt: new Date(1000).toISOString(),
      freshness: 'fresh',
      player: { id: 1, faction: 'allies', credits: 1000 },
      units,
      unitCount: units.length,
    },
  };
  return feed;
}

function capture(feed: Feed, manual = new Set<string>(), buildings = new Set<string>(), blocked = new Set<string>()) {
  const frame = readFrame(feed, 1000, true);
  assert.ok(frame.world);
  const units = new UnitRoleManager(() => []).forTask('external-bot', frame.world);
  const snapshot = snapshotForBot({ frame, units, mode: 'control', manualUnits: manual }, blocked, buildings);
  return { frame, units, snapshot };
}

function bind(feed: Feed, unitId = '11') {
  const { frame, snapshot } = capture(feed);
  const proposal = evacuate(snapshot, unitId);
  assert.ok(proposal && validAction(proposal));
  const intent = toIntent(proposal, snapshot, frame, 'evacuate');
  assert.ok(intent);
  return intent;
}

async function send(feed: Feed, order: Intent, expected = false) {
  const sent: unknown[] = [];
  const result = await sendIntent(
    {
      feed,
      orderUnit: fail,
      orderNativeUnit: fail,
      orderProduction: fail,
      orderHud: async request => {
        sent.push(request);
        return { ok: true, receipt: { sequence: 2 } };
      },
    },
    order,
    1000,
    true,
  );
  assert.deepEqual(sent, expected ? [{ matchId, action }] : []);
  assert.equal(result.kind === 'submitted', expected);
}

test('transport and garrison evacuation use one passenger ID without granting ordinary control', async () => {
  for (const kind of ['transported', 'garrisoned'] as const) {
    const feed = native(kind);
    const { snapshot, frame, units } = capture(feed);
    assert.equal(snapshot.evacuations?.length, 1);
    const group = snapshot.evacuations![0];
    assert.equal(group.containment, kind);
    assert.equal(group.containerId, '30');
    assert.deepEqual(
      group.passengers.map(p => p.id),
      ['11', '12'],
    );
    assert.deepEqual(evacuate(snapshot, '11'), action);
    assert.equal(evacuate(snapshot, '30'), undefined);
    const passenger = createWorld(snapshot).self.units.ofType('peacekeeper').first!;
    assert.equal(passenger.available, false);
    assert.deepEqual(passenger.evacuate(), action);
    assert.equal(passenger.setStance('hold_fire'), undefined);
    assert.ok(units.claim('11'));
    assert.equal(unitActionReason(snapshot, { type: 'move', direction: 'up', unitId: '11' }), 'unit_unavailable');
    if (kind === 'garrisoned') {
      assert.equal(frame.canControl, false);
      assert.ok(new BotManager('test', { step: fail, end() {} }).canControl(frame));
    }
    await send(feed, bind(feed), true);
  }
});

test('takeovers and reservations protect the entire group, including from direct unload abilities', () => {
  const feed = native();
  const { snapshot, frame } = capture(feed);
  const world = createWorld(snapshot);
  assert.equal(world.self.units.ofType('riptide').first!.useAbility('unload'), undefined);
  for (const blocked of [
    capture(feed, new Set(['11'])),
    capture(feed, new Set(['12'])),
    capture(feed, new Set(['30'])),
    capture(native('garrisoned'), undefined, new Set(['30'])),
    capture(feed, undefined, undefined, new Set(['unit:12'])),
    capture(feed, undefined, undefined, new Set(['unit:30'])),
  ]) {
    assert.equal(blocked.snapshot.evacuations?.[0].available, false);
    assert.equal(evacuate(blocked.snapshot, '11'), undefined);
    assert.equal(createWorld(blocked.snapshot).self.units.ofType('peacekeeper').first!.evacuate(), undefined);
    assert.equal(toIntent(action, blocked.snapshot, frame, 'manual'), undefined);
  }
});

test('missing capabilities, ambiguous rosters and container changes fail closed at binding and submission', async () => {
  const feed = native();
  const { snapshot, frame } = capture(feed);
  const intent = bind(feed);
  assert.equal(evacuate({ ...snapshot, evacuations: undefined }, '11'), undefined);
  assert.equal(toIntent(action, { ...snapshot, capturedAt: -1 }, frame, 'expired'), undefined);
  assert.equal(toIntent(action, { ...snapshot, matchId: 'old' }, frame, 'old'), undefined);
  const changes: ((sample: Sample) => void)[] = [
    sample => {
      sample.unitCount++;
    },
    sample => {
      sample.units[1].nativeId = 11;
    },
    sample => {
      sample.units[1].observationId = 'other';
    },
    sample => {
      sample.units[1].health = { ...health, current: 0 };
    },
    sample => {
      delete sample.units[0].unloadContainerId;
    },
    sample => {
      sample.units[0].unloadContainerId = 0xffffffff;
    },
    sample => {
      sample.units[0].unloadContainerId = 31;
    },
    sample => {
      sample.units[1].unloadContainerId = 31;
    },
    sample => {
      sample.units[1].typeId = 'different';
    },
  ];
  for (const change of changes) {
    const next = native();
    change(next.snapshot!);
    assert.equal(toIntent(action, snapshot, capture(next).frame, 'changed'), undefined);
    await send(next, intent);
  }
  const demo = native();
  demo.status.source = 'demo';
  assert.equal(capture(demo).snapshot.evacuations, undefined);
  await send(demo, intent);
  feed.snapshot!.freshness = 'stale';
  await send(feed, intent);
  feed.status.matchId = 'changed';
  await send(feed, intent);
});

test('only a later observation of every original passenger alive outside confirms evacuation', async () => {
  for (const timeout of [true, false]) {
    const feed = native();
    const { frame } = capture(feed);
    let world = frame.world;
    let now = 1000;
    const states: string[] = [];
    const executor = new CommandExecutor(
      async () => ({ kind: 'submitted', sequence: 3 }),
      () => world,
      () => {},
      () => {},
      () => now,
      (_, update) => states.push(update.state),
    );
    assert.ok(executor.dispatch('external-bot', bind(feed), frame));
    await Promise.resolve();
    for (const id of ['11', '12', '30']) assert.ok(executor.externalReservations().has('unit:' + id));
    const outside = world.observedUnits!.map(u => ({ ...u, contained: false }));
    for (const observedUnits of [
      outside,
      outside.filter(u => u.id !== '12'),
      outside.map(u => (u.id === '12' ? { ...u, contained: true } : u)),
      outside.map(u => (u.id === '12' ? { ...u, ownership: 'ally' as const } : u)),
      outside.map(u => (u.id === '12' ? { ...u, typeId: 'different' } : u)),
      outside.map(u => (u.id === '12' ? { ...u, health: { ...health, current: 0 } } : u)),
    ]) {
      world = { ...world, sequence: world.sequence + 1, observedUnits };
      executor.reconcile();
      assert.deepEqual(states, ['sending', 'submitted']);
    }
    if (timeout) {
      now += 4000;
      executor.reconcile();
      assert.equal(states.at(-1), 'unknown');
      feed.snapshot!.sequence++;
      assert.equal(executor.available('external-bot', bind(feed, '12'), capture(feed).frame), false);
      assert.equal(
        evacuate(capture(feed, undefined, undefined, new Set(executor.externalReservations())).snapshot, '12'),
        undefined,
      );
    } else {
      world = { ...world, sequence: world.sequence + 1, observedUnits: outside };
      executor.reconcile();
      assert.equal(states.at(-1), 'confirmed');
      assert.equal(executor.externalReservations().size, 0);
    }
  }
});
