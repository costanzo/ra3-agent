import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  budget,
  createWorld,
  gameObject,
  productionCount,
  ProductionPlan,
  propose,
  trainingCost,
  type Action,
} from '@ra3-agent/sdk';
import { readFrame, sendIntent } from '../../runtime/src/adapters/bridge-adapter';
import { describe, snapshotForBot, toIntent, validAction } from '../../runtime/src/bot/actions';
import type { Step } from '../../runtime/src/bot/protocol';
import { runMatch } from '../../runtime/src/bot/scenario';
import { Scheduler } from '../../runtime/src/bot/scheduler';
import { CommandExecutor } from '../../runtime/src/core/command-executor';
import type { Intent, TrainIntent } from '../../runtime/src/core/contracts';
import { UnitRoleManager } from '../../runtime/src/core/managers/unit-role-manager';
import type { Feed, ProductionOrder } from '../../runtime/src/feed';

const matchId = 'batch';
const buildingId = '10';
const kind = 'peacekeeper';
const { name, id: typeId } = gameObject(kind)!;
const single = { type: 'train', buildingId, kind } as const;
const batch = { ...single, count: 5 } as const;
const item = { name, typeId, state: 'producing', progress: 0 } as const;

function feed(credits = 1000): Extract<Feed, { connection: 'connected' }> {
  return {
    connection: 'connected',
    sound: null,
    snapshotReason: null,
    status: {
      matchId,
      gamePhase: 'in_match',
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
      player: { id: 1, faction: 'allies', credits },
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
          production: [],
          trainable: [{ name, typeId, cost: 200, structure: false }],
        },
      ],
    },
  };
}

function capture(input: Feed, manual = false) {
  const frame = readFrame(input, 1000, true);
  assert.ok(frame.world);
  const units = new UnitRoleManager(() => []).forTask('external-bot', frame.world);
  const snapshot = snapshotForBot({ frame, units, mode: 'control' }, new Set(), new Set(manual ? [buildingId] : []));
  const building = createWorld(snapshot).self.buildings.first!;
  return { frame, snapshot, building };
}

async function send(input: Feed, intent: Intent, expected?: 'train' | 'train_five') {
  const requests: ProductionOrder[] = [];
  const result = await sendIntent(
    {
      feed: input,
      orderUnit: async () => assert.fail(),
      orderNativeUnit: async () => assert.fail(),
      orderProduction: async request => {
        requests.push(request);
        return { ok: true, receipt: { sequence: 2 } };
      },
    },
    intent,
    1000,
    true,
  );
  assert.deepEqual(requests, expected ? [{ matchId, buildingId, action: { type: expected, typeId } }] : []);
  if (expected) assert.deepEqual(result, { kind: 'submitted', sequence: 2 });
  else assert.notEqual(result.kind, 'submitted');
}

test('a five-unit request uses one Bridge order and keeps default and explicit single orders compatible', async () => {
  for (const source of ['native', 'demo'] as const) {
    const input = feed();
    input.status.source = source;
    const { frame, snapshot, building } = capture(input);
    assert.deepEqual(building.train(kind), single);
    assert.deepEqual(building.train(typeId, 5), batch);
    assert.ok(building.canTrain(kind, 5));
    assert.equal(building.canTrain('barracks', 5), false);
    assert.equal(describe(batch), describe(single) + ' × 5');
    for (const action of [single, { ...single, count: 1 } as const, batch]) {
      assert.ok(validAction(action));
      const intent = toIntent(action, snapshot, frame, 'test')!;
      const { buildingId: _, ...order } = action;
      assert.deepEqual(intent.action, order);
      await send(input, intent, action === batch ? 'train_five' : 'train');
    }
  }
});

test('invalid count or price never falls back to a single unit', async () => {
  const input = feed();
  const { frame, snapshot, building } = capture(input);
  for (const count of [0, 2, 4, 6, -1, 1.5, '5', null, false]) {
    const invalid = { ...batch, count } as Action;
    assert.equal(validAction(invalid), false);
    assert.equal(building.train(kind, count as 5), undefined);
    assert.equal(toIntent(invalid, snapshot, frame, 'bad'), undefined);
    await send(input, { matchId, sequence: 1, buildingId, action: { type: 'train', kind, count: count as 5 } });
  }
  assert.equal(validAction({ type: 'sell', buildingId, count: 5 } as Action), false);
  for (const cost of [undefined, -1, 0.2, NaN, Number.MAX_SAFE_INTEGER]) assert.equal(trainingCost(cost, 5), undefined);
});

test('batch rechecks budget, reservations, availability and empty queues at binding and before sending', async () => {
  const input = feed(1100);
  const { frame, snapshot } = capture(input);
  const action = propose(snapshot, 'army', batch, { reserveCredits: 100 });
  const order = toIntent(action, snapshot, frame, 'test')!;
  await send(input, order, 'train_five');
  assert.equal(toIntent(propose(snapshot, 'army', batch, { reserveCredits: 101 }), snapshot, frame, 'test'), undefined);
  const manual = capture(input, true);
  assert.equal(manual.building.canTrain(kind, 5), false);
  assert.equal(toIntent(action, manual.snapshot, frame, 'manual'), undefined);
  assert.equal(toIntent(action, { ...snapshot, capturedAt: -1 }, frame, 'old'), undefined);
  const low = capture(feed(999));
  assert.equal(low.building.canTrain(kind, 5), false);
  assert.ok(low.building.canTrain(kind));
  const busy = feed(5000);
  busy.snapshot!.buildings![0].production = [item];
  const missing = feed();
  missing.snapshot!.buildings![0].production = null;
  const disabled = feed();
  disabled.snapshot!.buildings![0].trainable![0].disabledReason = '需要科技';
  for (const changed of [busy, missing, disabled, feed(1099)]) {
    const next = capture(changed);
    assert.equal(toIntent(action, snapshot, next.frame, 'changed'), undefined);
    assert.equal(toIntent(action, next.snapshot, frame, 'changed'), undefined);
    await send(changed, order);
  }
  const stale = feed();
  stale.snapshot!.freshness = 'stale';
  await send(stale, order);
});

test('pending counts and costs transfer exactly once to a partially accepted queue', async () => {
  const input = feed();
  const { frame, snapshot } = capture(input);
  let current = frame.world;
  const states: string[] = [];
  const executor = new CommandExecutor(
    async () => ({ kind: 'submitted', sequence: 2 }),
    () => current,
    () => assert.fail(),
    () => {},
    () => 1000,
    (_, update) => states.push(update.state),
  );
  const order = toIntent(batch, snapshot, frame, 'test')!;
  assert.ok(executor.dispatch('external-bot', order, frame));
  await setImmediate();
  assert.deepEqual(states, ['sending', 'submitted']);
  const economy = { ...snapshot.economy, inFlight: executor.pendingProduction(current) };
  assert.equal(budget(economy).submitted, 1000);
  assert.equal(budget(economy).available, 0);
  assert.equal(productionCount({ ...snapshot, economy }, kind).submitted, 5);
  input.snapshot!.sequence++;
  input.snapshot!.buildings![0].production = [{ ...item, progress: 50 }, item];
  const observed = capture(input);
  current = observed.frame.world;
  executor.reconcile();
  assert.deepEqual(states, ['sending', 'submitted', 'confirmed']);
  assert.equal(executor.pendingProduction(current), undefined);
  assert.equal(budget(observed.snapshot.economy).available, 700);
  assert.equal(productionCount(observed.snapshot, kind).total, 2);
});

test('unobserved batches stop production even if another unit enters the queue', async () => {
  const input = feed();
  const { frame, snapshot } = capture(input);
  let current = frame.world;
  let now = 1000;
  const failures: string[] = [];
  const executor = new CommandExecutor(
    async () => ({ kind: 'submitted', sequence: 2 }),
    () => current,
    (_, __, failure) => failures.push(failure),
    () => {},
    () => now,
  );
  const order = toIntent(batch, snapshot, frame, 'test')! as TrainIntent;
  assert.equal(executor.dispatch('external-bot', order, capture(feed(999)).frame), false);
  assert.ok(executor.dispatch('external-bot', order, frame));
  await setImmediate();
  input.snapshot!.sequence++;
  input.snapshot!.buildings![0].production = [{ ...item, typeId: gameObject('javelin')!.id }];
  current = capture(input).frame.world;
  executor.reconcile();
  assert.ok(executor.productionBusy);
  now += 4000;
  executor.reconcile();
  assert.deepEqual(failures, ['unknown']);
  assert.ok(executor.externalReservations().has('production'));
  assert.equal(executor.available('external-bot', { ...order, sequence: 2 }, capture(input).frame), false);
});

test('batch deduplication and rejection do not suppress single-unit proposals', () => {
  const scheduler = new Scheduler();
  const candidates = scheduler.choose([batch, single, { ...single, count: 1 }], ['a', 'b', 'c'], [], 1000);
  assert.ok(candidates[0].selected);
  assert.notEqual(candidates[1].reason, '重复指令');
  assert.equal(candidates[2].reason, '重复指令');
  const result = { id: 'a', status: 'rejected', action: batch, sequence: 1 } as const;
  scheduler.feedback(result);
  assert.ok(scheduler.choose([batch, single], ['d', 'e'], [], 1000)[1].selected);
  const plan = new ProductionPlan([{ kind, count: 5 }]);
  const { snapshot } = capture(feed());
  assert.equal(plan.onStep(snapshot)?.type, 'train');
  plan.onCommandResult(result);
  assert.equal(plan.onStep({ ...snapshot, sequence: 2 })?.type, 'train');
});

async function offlineTraining(t: TestContext, credits: number, count = 5) {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-batch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = join(dir, 'bot.cjs');
  await writeFile(
    entry,
    `module.exports = class {
      static apiVersion = 1
      onStep({sequence, yards: [yard], producers: [producer]}) {
        if (!producer) {
          if (yard.queue.length && !yard.queue[0].ready) return
          const position = {...yard.position, x: yard.position.x - 240}
          return {type: yard.queue.length ? 'place' : 'build', kind: 'barracks', buildingId: yard.id, position}
        }
        if (sequence === 5 || sequence === 6)
          return {type: 'train', buildingId: producer.id, kind: 'peacekeeper', count: ${count}}
        if (sequence === 15) return {type: 'train', buildingId: producer.id, kind: 'javelin'}
      }
    }`,
  );
  const steps: Step[] = [];
  const result = await runMatch(entry, matchId, {
    config: { name: 'batch', map: 'plain', spawn: 1, credits, income: 0, frames: 17, events: [] },
    write: row => {
      if ('snapshot' in row) steps[row.snapshot.sequence] = row;
    },
  });
  return { steps, result };
}

test('offline barracks prepay a batch once, release one unit at a time and accept single orders when idle', async t => {
  const { steps, result } = await offlineTraining(t, 2500);
  assert.equal(steps[5].snapshot.economy.credits, 2000);
  assert.equal(steps[6].results[0].status, 'confirmed');
  assert.equal(steps[7].results[0].reason, 'training_unavailable');
  for (let sequence = 6; sequence <= 15; ++sequence) {
    const { snapshot } = steps[sequence];
    const owned = Math.floor((sequence - 5) / 2);
    assert.equal(snapshot.economy.credits, 1000);
    assert.equal(budget(snapshot.economy).available, 1000);
    assert.deepEqual(snapshot.producers[0].queue, Array(5 - owned).fill(kind));
    const building = createWorld(snapshot).self.buildings.ofType('barracks').first!;
    assert.deepEqual(
      building.productionQueue?.map(item => item.kind),
      snapshot.producers[0].queue,
    );
    assert.ok(building.productionQueue?.every(item => item.id === undefined));
    assert.equal(building.pauseProduction('aaaaaaaa-aaaa-4aaa-9aaa-aaaaaaaaaaaa'), undefined);
    assert.deepEqual(snapshot.economy.queued, { peacekeeper: 5 - owned, javelin: 0 });
    assert.equal(snapshot.economy.owned.peacekeeper, owned);
    assert.equal(productionCount(snapshot, kind).total, 5);
  }
  assert.equal(steps[16].results[0].status, 'confirmed');
  assert.deepEqual(steps[16].snapshot.producers[0].queue, ['javelin']);
  assert.equal(steps[17].snapshot.economy.owned.javelin, 1);
  assert.deepEqual(steps[17].snapshot.producers[0].queue, []);
  assert.equal(result.credits, 700);
  assert.equal(result.units, 6);
});

test('offline training rejects insufficient funds and invalid batch counts without a partial order', async t => {
  const { steps } = await offlineTraining(t, 1499);
  assert.equal(steps[6].results[0].reason, 'training_unavailable');
  assert.equal(steps[7].results[0].reason, 'training_unavailable');
  assert.equal(steps[15].snapshot.economy.credits, 999);
  assert.deepEqual(steps[15].snapshot.producers[0].queue, []);
  assert.equal(steps[15].snapshot.units.length, 0);
  await assert.rejects(offlineTraining(t, 2500, 2), /模拟中收到无效动作/);
});
