import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { Action, Structure } from '@ra3-agent/sdk';
import { toIntent } from '../../runtime/src/bot/actions';
import { BotManager } from '../../runtime/src/bot/manager';
import type { Step } from '../../runtime/src/bot/protocol';
import type { Intent, ReadyFrame, Submission } from '../../runtime/src/core/contracts';
import { AgentRuntime } from '../../runtime/src/core/runtime';

const yard = '237';
const dock = 'AlliedNavalYard';
const site = { x: 1558, y: 798, z: 200 };
const place = (dx = 0): Action => ({
  type: 'place',
  kind: dock,
  buildingId: yard,
  position: { ...site, x: site.x + dx },
});
const train: Action = { type: 'train', kind: 'javelin', count: 1, buildingId: '244' };
const build: Action = { type: 'build', kind: dock, buildingId: yard, position: site };

interface Sample {
  complete?: boolean;
  product?: Structure | null;
  item?: string;
  detailKind?: Structure;
  producing?: boolean;
  placed?: boolean;
  player?: number;
}

function setup(...receipts: Submission[]) {
  const sent: Intent[] = [];
  let latest: Step;
  let current: ReadyFrame;
  let now = 0;
  let sequence = 0;
  let actions: Action[] = [];
  const factory = () =>
    new BotManager('test', {
      async step(input) {
        latest = input;
        return { type: 'decision', elapsedMs: 0, logs: [], actions };
      },
      end() {},
    });
  const agent = new AgentRuntime(
    factory,
    async intent => {
      sent.push(intent);
      return receipts.shift() ?? { kind: 'submitted' };
    },
    () => {},
    () => now,
  );

  async function step(time: number, orders: Action[] = [], sample: Sample = {}) {
    now = time;
    actions = orders;
    const { complete = true, product = dock, item, player = 2 } = sample;
    const base = {
      id: yard,
      position: { x: 1388, y: 1582, z: 210 },
      costs: new Map<Structure, number>([[dock, 1000]]),
      queue: product ? [{ kind: product, ready: true }] : [],
    };
    const frame: ReadyFrame = {
      matchId: 'm',
      canControl: false,
      canBuild: true,
      canTrain: true,
      world: {
        matchId: 'm',
        source: 'native',
        roster: { self: { id: player, buildingsComplete: complete }, allies: [], enemies: [] },
        capturedAt: time,
        sequence: ++sequence,
        soldiers: new Map(),
        visibleEnemies: [],
        production: {
          credits: 2000,
          remainingQueueCost: 0,
          complete: true,
          producers: new Map([['244', { id: '244', queue: [], options: new Map([['javelin', 300]]) }]]),
        },
        construction: {
          complete,
          owned: sample.placed ? [{ kind: dock, position: site }] : [],
          yards: new Map([
            [yard, base],
            ['other', { ...base, id: 'other', queue: [] }],
          ]),
        },
        buildings: [
          {
            id: yard,
            typeId: '0x61A093F6',
            ownership: 'local',
            constructionYard: true,
            position: base.position,
            productionQueue: product
              ? [
                  {
                    id: item,
                    typeId: '0x7848F598',
                    kind: sample.detailKind ?? product,
                    name: null,
                    progress: 100,
                    state: sample.producing ? 'producing' : 'ready_to_place',
                  },
                ]
              : [],
          },
        ],
      },
    };
    current = frame;
    agent.receive(frame, true);
    await setImmediate();
    return latest.snapshot;
  }
  return { agent, step, sent, results: () => latest.results, frame: () => current };
}

test('a timed-out dock placement isolates only its yard and allows an independent training order', async t => {
  const { agent, step, sent, results } = setup();
  t.after(() => agent.close());
  await step(0, [place()]);
  const pending = await step(3000, [train]);
  assert.equal(pending.producers[0].available, false);
  const unlocked = await step(3500, [place(), train]);
  assert.deepEqual(
    unlocked.yards.map(y => y.available),
    [false, true],
  );
  assert.equal(unlocked.producers[0].available, true);
  assert.equal(unlocked.economy.inFlight, undefined);
  assert.equal(results().at(-1)?.reason, 'observation_timeout');
  assert.deepEqual(
    sent.map(i => i.action.type),
    ['place', 'train'],
  );
});

test('only a fresh and continuous ready head permits one distinct site, never a second purchase', async t => {
  const { agent, step, sent } = setup();
  t.after(() => agent.close());
  await step(0, [place()]);
  await step(3500);
  await step(4000, [place(100)], { complete: false });
  await step(4500, [place(100)]);
  await step(5000, [place(100)]);
  const retry = await step(5500, [place(), place(59), build, place(100)]);
  assert.equal(retry.yards[0].available, true);
  assert.deepEqual(
    sent.map(i => i.sequence),
    [1, 6],
  );
  assert.deepEqual(sent[1].action, { type: 'place', kind: dock, position: { ...site, x: site.x + 100 } });
  await step(9000, [place(200)]);
  await step(10000, [place(200)]);
  assert.equal((await step(11000, [place(200)])).yards[0].available, false);
  assert.equal(sent.length, 2);
  // A late observation must free the yard for future work even after both placements timed out.
  await step(12000, [place(300)], { placed: true });
  await step(13000, [build], { product: null, placed: true });
  assert.equal(sent.length, 2);
  assert.equal((await step(14000, [], { product: null })).yards[0].available, true);
});

test('lost replies, late structures, changed owners and replacement jobs cannot authorize an alternate', async t => {
  for (const [receipt, sample] of [
    [{ kind: 'unknown', reason: 'request_failed' }, {}],
    [{ kind: 'submitted' }, { placed: true }],
    [{ kind: 'submitted' }, { player: 7 }],
    [{ kind: 'submitted' }, { item: 'replacement' }],
    [{ kind: 'submitted' }, { detailKind: 'barracks' }],
    [{ kind: 'submitted' }, { producing: true }],
  ] as const) {
    const { agent, step, sent } = setup(receipt);
    t.after(() => agent.close());
    await step(0, [place()]);
    await step(3500);
    for (const ms of [4000, 4500, 5000]) {
      const view = await step(ms, [place(100)], sample);
      assert.equal(view.yards[0].available, false);
      assert.equal(view.producers[0].available, true);
    }
    await step(5500, [build], { product: null });
    assert.deepEqual(
      sent.map(i => i.action.type),
      ['place', 'build'],
    );
  }
});

test('a distinct queue ID frees a new job but cannot inherit the old placement proposal', async t => {
  const { agent, step, frame } = setup();
  t.after(() => agent.close());
  await step(0, [place()], { item: 'first' });
  await step(3500, [], { item: 'first' });
  const before = await step(4500, [], { item: 'first' });
  assert.ok(toIntent(place(100), before, frame(), 'test'));
  const current = await step(4600, [], { item: 'second' });
  assert.equal(toIntent(place(100), before, frame(), 'test'), undefined);
  assert.ok(toIntent(place(), current, frame(), 'test'));
});

test('taking over a yard suppresses the alternate without blocking unrelated producers', async t => {
  const { agent, step, sent } = setup();
  t.after(() => agent.close());
  await step(0, [place()]);
  await step(3500);
  agent.takeOverProduction('m', yard);
  const view = await step(4500, [place(100), train]);
  assert.equal(view.yards[0].available, false);
  assert.deepEqual(
    sent.map(i => i.action.type),
    ['place', 'train'],
  );
});
