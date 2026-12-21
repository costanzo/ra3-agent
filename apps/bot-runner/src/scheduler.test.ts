import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { ActionManager, compose, ProductionPlan, propose, scout, type Action, type Snapshot } from '@ra3-agent/sdk';
import { configureAgent } from '../../../packages/runtime/src';
import { BotManager } from '../../../packages/runtime/src/bot/manager';
import { BotProcess } from '../../../packages/runtime/src/bot/process';
import type { Recording, Step } from '../../../packages/runtime/src/bot/protocol';
import type { ReplayFrame } from '../../../packages/runtime/src/bot/replay';
import { Scheduler, unitLaneBusy } from '../../../packages/runtime/src/bot/scheduler';
import { snapshotForBot, toIntent, validAction } from '../../../packages/runtime/src/bot/actions';
import type { Intent, ReadyFrame, StrategyProfile, Submission } from '../../../packages/runtime/src/core/contracts';

const move: Action = { type: 'move', direction: 'right', unitId: 'one' };
const hold: Action = { type: 'hold_ground', unitId: 'one' };
const train: Action = { type: 'train', kind: 'peacekeeper', buildingId: 'p' };

function frame(sequence: number, credits = 1000): ReadyFrame {
  return {
    matchId: 'm',
    canControl: true,
    canTrain: true,
    canBuild: false,
    world: {
      matchId: 'm',
      sequence,
      capturedAt: sequence * 100,
      visibleEnemies: [],
      soldiers: new Map([['one', { id: 'one', kind: 'peacekeeper', position: { x: 0, y: 0 }, stance: 'guard' }]]),
      production: {
        credits,
        complete: true,
        remainingQueueCost: 100,
        infantry: { peacekeeper: 1, javelin: 0 },
        producers: new Map([
          [
            'p',
            {
              id: 'p',
              queue: [],
              options: new Map([
                ['peacekeeper', 200],
                ['attack_dog', 200],
              ]),
            },
          ],
        ]),
      },
    },
  };
}

const sample = snapshotForBot(
  { frame: frame(1), mode: 'control', units: { reserved: () => new Set(), claim: () => true, release() {} } },
  new Set(),
  new Set(),
);

function rank(scheduler: Scheduler, actions: Action[], time = sample.capturedAt) {
  return scheduler.choose(
    actions,
    actions.map((_, i) => 'candidate-' + i),
    [],
    time,
  );
}

test('slow unit confirmations preserve turns across busy samples without delaying production', () => {
  const scheduler = new Scheduler();
  const actions = ['a', 'b', 'c'].map(unitId =>
    propose(sample, 'team', { type: 'move', direction: 'left', unitId }, { priority: 80 }),
  );
  for (const next of [0, 1, 2, 0]) {
    const round = rank(scheduler, actions);
    assert.equal(
      round.findIndex(c => c.selected),
      next,
    );
    for (let i = 0; i < 8; i++) {
      const rows = scheduler.choose(
        [...actions, train],
        ['a', 'b', 'c', 'p'],
        [unitLaneBusy, unitLaneBusy, unitLaneBusy],
        sample.capturedAt,
      );
      assert.equal(rows[3].selected, true);
      const other = (next + 1) % 3;
      assert.equal(rows[other].waited, round[other].waited + 1);
    }
  }
  scheduler.choose(actions, ['a', 'b', 'c'], [unitLaneBusy, '已被接管', unitLaneBusy], sample.capturedAt);
  assert.equal(rank(scheduler, actions)[1].waited, 0);
});

test('plain compose preserves order, stronger duplicate wins, invalid and expired tasks cannot run', async () => {
  const order = await compose({ onStep: () => [hold, move] }, { onStep: () => train }).onStep(sample);
  assert.deepEqual(order, [hold, move, train]);
  const scheduler = new Scheduler();
  for (let i = 0; i < 20; i++) assert.equal(rank(scheduler, [hold, move, train])[0].selected, true);
  const urgent = propose(sample, 'urgent', move, { source: 'defense', priority: 100, ttlMs: 50 });
  const rows = rank(scheduler, [move, train, urgent]);
  assert.equal(rows[2].selected, true);
  assert.equal(rows[0].reason, '重复指令');
  assert.equal(rows[2].action.task?.source, 'defense');
  assert.equal(rank(scheduler, [urgent], sample.capturedAt + 50)[0].selected, false);
  assert.equal(validAction({ ...urgent, task: { ...urgent.task!, priority: 101 } }), false);
  assert.throws(() => propose(sample, 'bad', train, { reserveCredits: -1 }));
});

test('equal tasks rotate, persistent priorities 100/70/0 all run within 13 eligible turns', () => {
  const scheduler = new Scheduler();
  const tasks = [move, { ...move, unitId: 'two' }, train].map((action, i) => propose(sample, String(i), action));
  const select = (items: Action[]) => rank(scheduler, items).find(c => c.selected)!.action.task!.id;
  assert.deepEqual(
    Array.from({ length: 6 }, () => select(tasks)),
    ['0', '1', '2', '0', '1', '2'],
  );
  scheduler.resetTurns();
  const priorities = [100, 70, 0];
  const competition = tasks.map((action, i) =>
    propose(sample, ['defense', 'scout', 'reinforce'][i], action, { priority: priorities[i] }),
  );
  const history = Array.from({ length: 100 }, () => select(competition));
  assert.equal(history[0], 'defense');
  for (let i = 0; i <= history.length - 13; i++) assert.equal(new Set(history.slice(i, i + 13)).size, 3);
  rank(scheduler, []);
  assert.equal(select(competition), 'defense');
});

test('reservations exclude their owner, recheck the latest balance, cancellation discards asynchronous work', async () => {
  const tasks = new ActionManager().add('opening', { onStep: () => train }).add('training', { onStep: () => train });
  tasks.reserve('opening', 600);
  const [owner, other] = await tasks.onStep(sample);
  assert.equal(owner.task?.reserveCredits, 0);
  assert.equal(other.task?.reserveCredits, 600);
  assert.ok(toIntent(other, sample, frame(2, 900), 'test'));
  assert.equal(toIntent(other, sample, frame(2, 899), 'test'), undefined);
  tasks.cancel('opening');
  assert.equal((await tasks.onStep(sample))[0].task?.reserveCredits, 0);
  const slow = new ActionManager().add('slow', {
    async onStep() {
      await setImmediate();
      return move;
    },
  });
  const pending = slow.onStep(sample);
  slow.cancel('slow');
  assert.deepEqual(await pending, []);
});

test('scout acquires one dog only with a complete roster and no existing or queued dog', async () => {
  const behavior = scout([{ x: 200, y: 0 }], { trainIfMissing: true });
  const input: Snapshot = { ...sample, roster: { self: { id: 1, unitsComplete: true }, allies: [], enemies: [] } };
  assert.equal(await behavior.onStep(sample), undefined);
  assert.deepEqual(await behavior.onStep(input), { ...train, kind: 'attack_dog' });
  assert.equal(
    await behavior.onStep({ ...input, producers: [{ ...input.producers[0], queue: ['attack_dog'] }] }),
    undefined,
  );
  assert.equal(
    await behavior.onStep({ ...input, units: [{ ...input.units[0], kind: 'attack_dog', available: false }] }),
    undefined,
  );
  assert.deepEqual(await behavior.onStep({ ...input, units: [{ ...input.units[0], kind: 'attack_dog' }] }), move);
});

function setup(
  outcome: Submission | Promise<Submission>,
  action: Action | ((step: Step) => Action | undefined) = train,
) {
  let now = 0;
  const sent: Intent[] = [],
    steps: Step[] = [];
  let manager!: BotManager;
  const profile: StrategyProfile = {
    id: 'external-bot',
    version: 1,
    create() {
      manager = new BotManager('test', {
        async step(input) {
          steps.push(input);
          const next = typeof action === 'function' ? action(input) : propose(input.snapshot, 'task', action);
          return { type: 'decision', elapsedMs: 0, logs: [], actions: next ? [next] : [] };
        },
        end() {},
      });
      return { managers: [manager], bot: manager.status };
    },
  };
  const agent = configureAgent([profile], profile.id)(
    async intent => {
      sent.push(intent);
      return outcome;
    },
    () => {},
    () => now,
  );
  async function advance(sequence: number) {
    agent.receive(frame(sequence));
    await setImmediate();
  }
  return {
    agent,
    profile,
    sent,
    steps,
    advance,
    manager: () => manager,
    clock: (time: number) => {
      now = time;
    },
  };
}

test('only proven temporary non-delivery permits two fresh retries, never observation or permanent failure', async () => {
  for (const [outcome, count] of [
    [{ kind: 'busy', reason: 'input_busy' }, 3],
    [{ kind: 'busy', reason: 'snapshot_stale' }, 3],
    [{ kind: 'busy', reason: 'disconnected' }, 3],
    [{ kind: 'rejected', reason: 'invalid_point' }, 1],
    [{ kind: 'busy', reason: 'match_changed' }, 1],
    [{ kind: 'unknown', reason: 'command_unconfirmed' }, 1],
    [{ kind: 'unknown', reason: 'request_failed' }, 1],
  ] as const) {
    const { advance, agent, sent, steps } = setup(outcome);
    await advance(1);
    assert.equal(sent.length, 0);
    assert.equal(agent.status.bot?.trace?.candidates[0].selected, true);
    assert.equal(agent.status.bot?.feedback, undefined);
    agent.setMode('control', 'm');
    for (let i = 2; i <= 9; i++) await advance(i);
    assert.equal(sent.length, count, outcome.reason);
    assert.equal(new Set(sent.map(intent => intent.sequence)).size, count);
    if (outcome.kind === 'unknown') {
      const [result] = steps[2].results;
      assert.equal(result.status, 'unknown');
      assert.equal(result.reason, outcome.reason);
      assert.equal(result.retryable, undefined);
    }
    agent.close();
  }
});

test('the final temporary failure lets the production plan choose another product', async () => {
  const plan = new ProductionPlan([
    { kind: 'peacekeeper', count: 2, priority: 60 },
    { kind: 'attack_dog', count: 1 },
  ]);
  const { agent, advance, sent, steps } = setup({ kind: 'busy', reason: 'input_busy' }, ({ snapshot, results }) => {
    for (const result of results) plan.onCommandResult(result);
    return plan.onStep(snapshot);
  });
  await advance(1);
  agent.setMode('control', 'm');
  for (let sequence = 2; sequence <= 5; sequence++) await advance(sequence);
  const results = steps.flatMap(step => step.results);
  assert.deepEqual(
    results.map(r => r.retryable),
    [true, true, false],
  );
  assert.deepEqual(
    sent.map(i => i.action.type === 'train' && i.action.kind),
    ['peacekeeper', 'peacekeeper', 'peacekeeper', 'attack_dog'],
  );
  agent.close();
});

test('a transient queue observed before the HTTP reply survives a disconnect only at the receipt sequence or later', async () => {
  for (const sequence of [3, 4]) {
    let reply!: (outcome: Submission) => void;
    const response = new Promise<Submission>(resolve => {
      reply = resolve;
    });
    const { agent, advance, clock, steps } = setup(response, ({ snapshot }) =>
      snapshot.sequence === 2 ? train : undefined,
    );
    await advance(1);
    agent.setMode('control', 'm');
    await advance(2);
    const queued = frame(3);
    const production = queued.world.production!;
    const producer = production.producers.get('p')!;
    queued.world = {
      ...queued.world,
      production: { ...production, producers: new Map([['p', { ...producer, queue: ['peacekeeper'] }]]) },
    };
    agent.receive(queued);
    await setImmediate();
    await advance(4);
    assert.equal(steps.at(-1)?.snapshot.economy.inFlight, undefined);
    assert.equal(steps.at(-1)?.snapshot.producers[0].available, false);
    const disconnected = { world: null, matchId: null, reason: 'disconnected' } as const;
    agent.receive(disconnected);
    reply({ kind: 'submitted', sequence });
    await setImmediate();
    clock(4000);
    agent.receive(disconnected);
    await advance(5);
    const last = steps.at(-1)!;
    assert.equal(last.snapshot.producers[0].available, sequence === 3);
    assert.deepEqual(
      last.results.map(r => r.status),
      ['submitted', sequence === 3 ? 'confirmed' : 'unknown'],
    );
    if (sequence === 4) assert.equal(last.results.at(-1)?.reason, 'observation_timeout');
    agent.close();
  }
});

test('cancelling a control decision reports its unsent proposals once to the same Bot', async () => {
  const { agent, advance, steps, sent } = setup({ kind: 'submitted' });
  await advance(1);
  agent.setMode('control', 'm');
  agent.receive(frame(2));
  agent.setMode('paused', 'm');
  await setImmediate();
  assert.equal(sent.length, 0);
  agent.receive(frame(3));
  agent.setMode('control', 'm');
  await setImmediate();
  await advance(4);
  const skipped = steps.flatMap(step => step.results).filter(result => result.status === 'skipped');
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].sequence, 2);
  assert.equal(skipped[0].retryable, undefined);
  assert.deepEqual(
    sent.map(i => i.sequence),
    [3],
  );
  agent.close();
});

test('unknown receipt and duplicate updates never unlock a unit, delayed confirmation releases it once', async () => {
  const { advance, agent, sent, steps, manager } = setup({ kind: 'unknown', reason: 'request_failed' }, move);
  await advance(1);
  agent.setMode('control', 'm');
  await advance(2);
  manager().onCommand(sent[0], { state: 'unknown' });
  manager().onCommand(sent[0], { state: 'submitted' });
  await advance(3);
  assert.equal(steps.at(-1)?.snapshot.units[0].available, false);
  assert.equal(sent.length, 1);
  const next = frame(4);
  next.world = {
    ...next.world,
    soldiers: new Map([['one', { ...next.world.soldiers.get('one')!, position: { x: 80, y: 0 } }]]),
  };
  agent.receive(next);
  await setImmediate();
  manager().onCommand(sent[0], { state: 'confirmed' });
  const results = agent.status.bot!.feedback!.filter(row => row.id === steps[2].results[0].id);
  assert.deepEqual(
    results.map(r => r.status),
    ['unknown', 'confirmed'],
  );
  assert.equal(steps.at(-1)?.snapshot.units[0].available, true);
  agent.close();
});

test('pending and timed-out production remain unavailable across worker reloads until match change', async () => {
  const { advance, agent, profile, sent, steps, clock } = setup({ kind: 'submitted' });
  await advance(1);
  agent.setMode('control', 'm');
  await advance(2);
  for (const i of [3, 5]) {
    agent.selectBot(profile, frame(i));
    await setImmediate();
    assert.equal(steps.at(-1)?.snapshot.producers[0].available, false);
    agent.setMode('control', 'm');
    clock(4000);
    await advance(i + 1);
    assert.equal(sent.length, 1);
  }
  const next = frame(1);
  next.matchId = 'new';
  next.world = { ...next.world, matchId: 'new' };
  agent.receive(next);
  await setImmediate();
  assert.equal(steps.at(-1)?.snapshot.producers[0].available, true);
  agent.close();
});

test('timeout is terminal and stays protected even if an obsolete confirmation arrives', async () => {
  const { agent, advance, sent, clock, manager, steps } = setup({ kind: 'unknown', reason: 'request_failed' });
  await advance(1);
  agent.setMode('control', 'm');
  await advance(2);
  clock(3500);
  await advance(3);
  manager().onCommand(sent[0], { state: 'confirmed' });
  await advance(4);
  assert.equal(sent.length, 1);
  assert.equal(steps.at(-1)?.snapshot.producers[0].available, false);
  assert.deepEqual(
    agent.status.bot?.feedback?.map(r => r.reason),
    ['request_failed', 'observation_timeout'],
  );
  agent.close();
});

test('placement hints require a current ready yard in control mode and clear on pause', async () => {
  const profile: StrategyProfile = {
    id: 'external-bot',
    version: 1,
    create() {
      const manager = new BotManager('handoff', {
        async step() {
          return {
            type: 'decision',
            actions: [],
            logs: [],
            elapsedMs: 0,
            manualPlacement: { buildingId: 'yard', kind: 'refinery' },
          };
        },
        end() {},
      });
      return { managers: [manager], bot: manager.status };
    },
  };
  const agent = configureAgent([profile], profile.id)(
    async () => assert.fail('unexpected order'),
    () => {},
  );
  async function advance(sequence: number, ready: boolean) {
    const next = frame(sequence);
    next.canBuild = true;
    const position = { x: 100, y: 200, z: 0 };
    next.world = {
      ...next.world,
      source: 'native',
      construction: {
        complete: true,
        owned: [{ kind: 'refinery', position }],
        yards: new Map([
          [
            'yard',
            { id: 'yard', position, costs: new Map([['refinery', 2000]]), queue: [{ kind: 'refinery', ready }] },
          ],
        ]),
      },
    };
    agent.receive(next);
    await setImmediate();
    return agent.status.bot?.manualPlacement;
  }
  try {
    assert.equal(await advance(1, true), undefined);
    agent.setMode('control', 'm');
    assert.deepEqual(await advance(2, true), { kind: 'refinery', number: 2 });
    assert.equal(await advance(3, false), undefined);
    assert.deepEqual(await advance(4, true), { kind: 'refinery', number: 2 });
    agent.setMode('paused', 'm');
    assert.equal(agent.status.bot?.manualPlacement, undefined);
  } finally {
    agent.close();
  }
});

test('a cancelled pending decision is recorded as discarded and cannot issue a command', async () => {
  const records: Recording[] = [];
  const profile: StrategyProfile = {
    id: 'external-bot',
    version: 1,
    create() {
      const manager = new BotManager(
        'slow',
        {
          async step() {
            await setImmediate();
            return { type: 'decision', actions: [move], logs: [], elapsedMs: 1 };
          },
          end() {},
        },
        row => records.push(row),
      );
      return { managers: [manager], bot: manager.status };
    },
  };
  const agent = configureAgent([profile], profile.id)(
    () => assert.fail('cancelled command'),
    () => {},
  );
  agent.receive(frame(1));
  await setImmediate();
  agent.setMode('paused', 'm');
  await setImmediate();
  agent.setMode('observe', 'm');
  agent.receive(frame(2));
  agent.takeOver('m', 'one');
  await setImmediate();
  await setImmediate();
  agent.close();
  assert.deepEqual(
    records.map(r => ('type' in r ? (r.type === 'discarded' ? r.reason : r.type) : 'step')),
    ['step', '已暂停', 'step', '单位已接管'],
  );
});

test('record and replay agree on retry exhaustion regardless of elapsed time and detect a strategy change', async () => {
  const entry = resolve('examples/hello-bot/dist/bot.cjs');
  const recordings: Recording[] = [];
  const profile: StrategyProfile = {
    id: 'external-bot',
    version: 1,
    create() {
      const manager = new BotManager('hello', new BotProcess(entry), row => recordings.push(row));
      return { managers: [manager], bot: manager.status };
    },
  };
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-trace-'));
  let ready!: () => void;
  let sequence = 0;
  const agent = configureAgent([profile], profile.id)(
    async () => ({ kind: 'busy', reason: 'input_busy' }),
    status => {
      if (status.bot?.trace?.sequence === sequence || status.bot?.error) ready();
    },
  );
  try {
    for (sequence = 1; sequence <= 5; sequence++) {
      const accepted = new Promise<void>(resolve => {
        ready = resolve;
      });
      if (sequence === 2) agent.setMode('control', 'm');
      agent.receive(frame(sequence));
      await accepted;
      assert.equal(agent.status.bot?.error, undefined);
    }
    agent.close();
    const record = recordings[1];
    assert.ok('type' in record && record.type === 'arbitration');
    record.trace.elapsedMs = 999;
    const file = resolve(dir, 'replay.jsonl');
    writeFileSync(file, recordings.map(row => JSON.stringify(row)).join('\n'));
    for (const [bot, expected] of [
      [entry, true],
      [resolve('examples/production-bot/dist/bot.cjs'), false],
    ] as const) {
      const replay = execFileSync(process.execPath, [resolve('apps/bot-runner/dist/cli.cjs'), bot, '--replay', file], {
        encoding: 'utf8',
      });
      const rows: ReplayFrame[] = replay
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
      assert.equal(rows.length, 5);
      assert.ok(rows.every(row => row.matchesRecording === expected));
      assert.deepEqual(
        rows.flatMap(row => row.feedback.map(result => result.retryable)),
        [true, true, false],
      );
      const last = rows.at(-1)!.recordedCandidates![0];
      assert.equal(last.retries, 2);
      assert.equal(last.selected, false);
    }
  } finally {
    agent.close();
    rmSync(dir, { recursive: true });
  }
});
