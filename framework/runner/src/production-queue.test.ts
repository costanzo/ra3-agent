import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createWorld, gameObject, type Action, type QueueOrder } from '@ra3-agent/sdk';
import { configureAgent } from '../../runtime/src';
import { readFrame, sendIntent } from '../../runtime/src/adapters/bridge-adapter';
import { describe, snapshotForBot, toIntent, validAction } from '../../runtime/src/bot/actions';
import { BotManager } from '../../runtime/src/bot/manager';
import { Scheduler } from '../../runtime/src/bot/scheduler';
import { describeAgent } from '../../runtime/src/command-labels';
import { CommandExecutor } from '../../runtime/src/core/command-executor';
import type { Intent, StrategyProfile } from '../../runtime/src/core/contracts';
import { UnitRoleManager } from '../../runtime/src/core/managers/unit-role-manager';
import type { Feed, ProductionOrder, ProductionResult, Snapshot as Sample } from '../../runtime/src/feed';

const matchId = 'queue';
const buildingId = 'demo-barracks-west';
const itemId = '1762e50d-2b33-440d-9c9d-53161c4d554d';
const tail = 'eb4ec60a-aa23-47a6-bff9-e9c6edf2299b';
const other = '4d1e5eec-5e51-4ee9-99f6-0784302344a0';
const pause = { type: 'pause', itemId, buildingId } as const;
const product = { typeId: 'Peacekeeper', name: '维和步兵' };
type Building = NonNullable<Sample['buildings']>[number];
type Item = NonNullable<Building['production']>[number];

function demo(state: Item['state'] = 'producing'): Extract<Feed, { connection: 'connected' }> {
  return {
    connection: 'connected',
    snapshotReason: null,
    sound: null,
    status: {
      gamePhase: 'in_match',
      matchId,
      source: 'demo',
      buildSupport: 'supported',
      gameBuild: 'demo-ra3',
      snapshotState: 'fresh',
    },
    snapshot: {
      matchId,
      sequence: 1,
      capturedAt: new Date(1000).toISOString(),
      freshness: 'fresh',
      player: { id: 1, faction: 'allies', credits: 0 },
      units: [],
      unitCount: 0,
      buildingCount: 1,
      buildings: [
        {
          instanceId: buildingId,
          name: '兵营',
          typeId: gameObject('barracks')!.id,
          position: { x: 100, y: 100, z: 0 },
          health: { current: 100, max: 100 },
          trainable: [
            { ...product, cost: 200 },
            { typeId: 'AttackDog', name: '警犬', cost: 200 },
          ],
          production: [
            { ...product, progress: 40, id: itemId, state },
            { ...product, progress: 0, id: tail, state: 'queued' },
          ],
        },
      ],
    },
  };
}

function capture(feed: Feed, manual = new Set<string>(), blocked = new Set<string>()) {
  const frame = readFrame(feed, 1000, true);
  assert.ok(frame.world);
  const units = new UnitRoleManager(() => []).forTask('external-bot', frame.world);
  const snapshot = snapshotForBot({ frame, units, mode: 'control' }, blocked, manual);
  const world = createWorld(snapshot);
  return { frame, snapshot, world, building: world.self.buildings.first! };
}

async function send(
  feed: Feed,
  order: Intent,
  expected?: QueueOrder['type'],
  result: ProductionResult = { ok: true, receipt: { sequence: 2 } },
) {
  const sent: ProductionOrder[] = [];
  const submission = await sendIntent(
    {
      feed,
      orderUnit: async () => assert.fail(),
      orderNativeUnit: async () => assert.fail(),
      orderProduction: async request => {
        sent.push(request);
        return result;
      },
    },
    order,
    1000,
    true,
  );
  assert.deepEqual(sent, expected ? [{ matchId, buildingId, action: { type: expected, itemId } }] : []);
  if (!expected) assert.notEqual(submission.kind, 'submitted');
  return submission;
}

test('local production detail preserves repeated products and distinguishes idle, unreadable and missing queues', () => {
  const feed = demo();
  const { building, snapshot } = capture(feed);
  assert.deepEqual(
    building.productionQueue,
    feed.snapshot!.buildings![0].production!.map(item => ({ ...item, kind: 'peacekeeper' })),
  );
  assert.ok(Object.isFrozen(building.productionQueue?.[0]));
  assert.deepEqual(building.producer?.queue, ['peacekeeper', 'peacekeeper']);
  assert.equal(snapshot.economy.queued.peacekeeper, 2);
  assert.equal(snapshot.economy.remainingQueueCost, 320);
  const old = createWorld({ ...snapshot, buildings: snapshot.buildings.map(({ productionQueue, ...rest }) => rest) });
  assert.equal(old.self.buildings.first!.productionQueue, undefined);
  assert.equal(old.self.buildings.first!.pauseProduction(itemId), undefined);
  feed.snapshot!.buildings![0].production = [];
  assert.deepEqual(capture(feed).building.productionQueue, []);
  feed.snapshot!.buildings![0].production = null;
  const missing = capture(feed);
  assert.equal(missing.building.productionQueue, null);
  assert.equal(missing.snapshot.economy.complete, false);
});

test('native construction and unrecognized products stay readable without synthetic identities or controls', async () => {
  const feed = demo();
  const { snapshot, frame } = capture(feed);
  const order = toIntent(pause, snapshot, frame, 'test')!;
  feed.status.source = 'native';
  assert.equal(capture(feed).building.pauseProduction(itemId), undefined);
  await send(feed, order);
  const local = feed.snapshot!.buildings![0];
  delete local.instanceId;
  local.typeId = gameObject('AlliedConstructionYard')!.id;
  local.production = [
    { typeId: gameObject('barracks')!.id, name: '兵营', progress: 100, state: 'ready_to_place' },
    { typeId: 'unknown', name: null, progress: null },
  ];
  feed.snapshot!.mapBuildings = [structuredClone(local)];
  const { building, world } = capture(feed);
  assert.equal(building.productionQueue?.[0].kind, 'barracks');
  assert.equal(building.productionQueue?.[0].state, 'ready_to_place');
  assert.equal(building.productionQueue?.[0].id, undefined);
  assert.equal(building.productionQueue?.[1].typeId, 'unknown');
  assert.equal(building.productionQueue?.[1].kind, undefined);
  assert.equal(building.productionQueue?.[1].progress, null);
  assert.equal(world.neutral.buildings.first!.productionQueue, undefined);
});

test('only eligible Demo head operations reach the Bridge with their UUID and exact action shape', async () => {
  for (const state of ['producing', 'waiting_for_funds', 'paused'] as const) {
    const feed = demo(state);
    const { building, snapshot, frame } = capture(feed);
    const paused = state === 'paused';
    assert.equal(!!building.pauseProduction(itemId), !paused);
    assert.equal(!!building.resumeProduction(itemId), paused);
    assert.equal(building.cancelProduction(tail), undefined);
    assert.equal(toIntent({ ...pause, itemId: tail }, snapshot, frame, 'test'), undefined);
    for (const method of [paused ? building.resumeProduction : building.pauseProduction, building.cancelProduction]) {
      const action = method(itemId)!;
      assert.ok(validAction(action));
      const order = toIntent(action, snapshot, frame, 'test')!;
      assert.deepEqual(await send(feed, order, action.type), { kind: 'submitted', sequence: 2 });
      assert.ok(describe(action).includes(itemId));
      assert.ok(describeAgent(order, feed.snapshot).action.includes(product.name));
    }
  }
  for (const id of [undefined, null, '', 1, '0', 'Peacekeeper', 'unknown'])
    assert.equal(validAction({ ...pause, itemId: id } as Action), false);
  assert.equal(validAction({ ...pause, kind: 'peacekeeper' } as Action), false);
  const candidates = new Scheduler().choose([pause, pause, { ...pause, itemId: tail }], ['a', 'b', 'c'], [], 1000);
  assert.equal(candidates[1].reason, '重复指令');
  assert.notEqual(candidates[2].reason, '重复指令');
});

test('binding and submission recheck queue identity, status, completeness, match and freshness', async () => {
  const feed = demo();
  const { snapshot, frame } = capture(feed);
  const order = toIntent(pause, snapshot, frame, 'test')!;
  for (const change of [
    (sample, queue) => {
      queue[0].id = other;
    },
    (sample, queue) => {
      queue[0].typeId = 'AttackDog';
    },
    (sample, queue) => {
      queue[1].id = itemId;
    },
    (sample, queue) => {
      delete queue[0].id;
    },
    (sample, queue) => {
      delete queue[0].state;
    },
    (sample, queue) => {
      queue[0].state = 'paused';
    },
    (sample, queue) => {
      queue[0].state = 'queued';
    },
    (sample, queue) => {
      queue[0].state = 'ready_to_place';
    },
    sample => {
      sample.buildingCount = 2;
    },
    sample => {
      sample.buildings![0].production = null;
    },
  ] as ((sample: Sample, queue: Item[]) => void)[]) {
    const changed = demo();
    change(changed.snapshot!, changed.snapshot!.buildings![0].production!);
    const next = capture(changed);
    assert.equal(toIntent(pause, snapshot, next.frame, 'test'), undefined);
    assert.equal(toIntent(pause, next.snapshot, frame, 'test'), undefined);
    await send(changed, order);
  }
  for (const state of [capture(feed, new Set([buildingId])), capture(feed, undefined, new Set(['production']))]) {
    assert.equal(state.building.pauseProduction(itemId), undefined);
    assert.equal(toIntent(pause, state.snapshot, frame, 'test'), undefined);
  }
  const changedPlayer = demo();
  changedPlayer.snapshot!.player.id++;
  assert.equal(toIntent(pause, snapshot, capture(changedPlayer).frame, 'new player'), undefined);
  const switched = demo();
  switched.status.matchId = switched.snapshot!.matchId = 'next';
  assert.equal(toIntent(pause, snapshot, capture(switched).frame, 'test'), undefined);
  await send(switched, order);
  const stale = demo();
  stale.snapshot!.freshness = 'stale';
  await send(stale, order);
  assert.deepEqual(await send(feed, order, 'pause', { ok: false, reason: 'queue_changed' }), {
    kind: 'busy',
    reason: 'queue_changed',
  });
  assert.equal((await send(feed, order, 'pause', { ok: true, receipt: { sequence: 1 } })).kind, 'unknown');
});

test('only the original job changing state confirms pause and resume, cancellation remains submission-only', async () => {
  for (const type of ['pause', 'resume', 'cancel'] as const) {
    const feed = demo(type === 'resume' ? 'paused' : 'producing');
    const { snapshot, frame } = capture(feed);
    const order = toIntent({ ...pause, type }, snapshot, frame, 'test')!;
    let current = frame.world;
    const states: string[] = [];
    const executor = new CommandExecutor(
      async () => ({ kind: 'submitted', sequence: 3 }),
      () => current,
      () => assert.fail(),
      () => {},
      () => 1000,
      (_, update) => states.push(update.state),
    );
    assert.ok(executor.dispatch('external-bot', order, frame));
    await setImmediate();
    assert.equal(executor.productionBusy, type !== 'cancel');
    const next = demo(type === 'resume' ? 'waiting_for_funds' : 'paused');
    const observe = () => {
      next.snapshot!.sequence++;
      current = capture(next).frame.world;
      executor.reconcile();
    };
    observe();
    next.snapshot!.buildings![0].production![0].id = other;
    observe();
    next.snapshot!.buildings![0].production![0].id = itemId;
    next.status.matchId = next.snapshot!.matchId = 'next';
    observe();
    next.status.matchId = next.snapshot!.matchId = matchId;
    if (type === 'cancel') next.snapshot!.buildings![0].production!.shift();
    assert.deepEqual(states, ['sending', 'submitted']);
    observe();
    assert.equal(states.at(-1), type === 'cancel' ? 'submitted' : 'confirmed');
    assert.equal(executor.productionBusy, false);
  }
});

test('a manual takeover discards a slow Bot proposal and prevents fresh queue actions', async () => {
  const feed = demo();
  const sent: Intent[] = [];
  const profile: StrategyProfile = {
    id: 'external-bot',
    version: 1,
    create() {
      const manager = new BotManager('test', {
        async step() {
          return { type: 'decision', actions: [pause], logs: [], elapsedMs: 0 };
        },
        end() {},
      });
      return { managers: [manager], bot: manager.status };
    },
  };
  const agent = configureAgent([profile], profile.id)(
    async intent => {
      sent.push(intent);
      return { kind: 'submitted', sequence: 3 };
    },
    () => {},
    () => 1000,
  );
  try {
    agent.receive(capture(feed).frame);
    await setImmediate();
    assert.equal(agent.status.bot?.trace?.candidates[0].selected, true);
    agent.setMode('control', matchId);
    feed.snapshot!.sequence++;
    agent.receive(capture(feed).frame);
    agent.takeOverProduction(matchId, buildingId);
    await setImmediate();
    feed.snapshot!.sequence++;
    agent.receive(capture(feed).frame);
    await setImmediate();
    assert.equal(agent.status.bot?.trace?.candidates[0].reason, '已被接管');
    assert.deepEqual(sent, []);
  } finally {
    agent.close();
  }
});

test('a manual pause cannot confirm an order that lost its receipt', async () => {
  const { snapshot, frame } = capture(demo());
  const order = toIntent(pause, snapshot, frame, 'pause')!;
  let world = frame.world;
  let now = 0;
  const states: string[] = [];
  const executor = new CommandExecutor(
    async () => ({ kind: 'unknown', reason: 'request_failed' }),
    () => world,
    () => {},
    () => {},
    () => now,
    (_, update) => states.push(update.state),
  );
  assert.ok(executor.dispatch('external-bot', order, frame));
  await setImmediate();
  world = { ...capture(demo('paused')).frame.world, sequence: 2 };
  now = 5000;
  executor.reconcile();
  assert.ok(!states.includes('confirmed'));
  assert.equal(states.at(-1), 'unknown');
});
