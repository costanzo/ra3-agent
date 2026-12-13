import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { autoReinforcement, compose, nextStep, opening, sentry } from '../../../packages/sdk/src';
import { configureAgent } from '../../../packages/runtime/src';
import type { Intent, ReadyFrame, StrategyProfile } from '../../../packages/runtime/src/core/contracts';
import { BotManager } from '../../../packages/runtime/src/bot/manager';
import { BotProcess } from '../../../packages/runtime/src/bot/process';
import type { Decision, Step } from '../../../packages/runtime/src/bot/protocol';
import type { Action } from '../../../packages/sdk/src';

function frame(sequence: number, matchId = 'a'): ReadyFrame {
  return {
    matchId, canControl: true, canTrain: true, canBuild: false,
    world: { matchId, sequence, capturedAt: sequence * 100, visibleEnemies: [],
      soldiers: new Map([['one', { id: 'one', kind: 'peacekeeper', position: { x: 0, y: 0 }, stance: 'guard' }]]),
      production: { credits: 1000, remainingQueueCost: 0, complete: true, infantry: { peacekeeper: 1, javelin: 0 },
        producers: new Map([['yard', { id: 'yard', options: new Map([['javelin', 300]]), queue: [] }]]) },
    },
  };
}

const move: Action = { type: 'move', unitId: 'one', direction: 'right' };
const train: Action = { type: 'train', buildingId: 'yard', kind: 'javelin' };

function setup(outcome: 'submitted' | 'unknown' = 'submitted') {
  const steps: Step[] = [];
  const sent: Intent[] = [];
  const finish: ((actions: Action[]) => void)[] = [];
  const profile: StrategyProfile = {
    id: 'test', version: 1,
    create() {
      const manager = new BotManager('test', {
        step(input) {
          steps.push(input);
          return new Promise<Decision>(resolve => {
            finish.push(actions => resolve({ type: 'decision', actions, elapsedMs: 1, logs: [] }));
          });
        },
        end() {},
      });
      return { managers: [manager], bot: manager.status };
    },
  };
  const agent = configureAgent([profile], profile.id)(async intent => {
    sent.push(intent);
    return { kind: outcome };
  }, () => {});
  agent.receive(frame(1));
  return { agent, steps, sent, finish };
}

test('host filters squad membership, retains unrelated teams on takeover and clears stale data', async () => {
  const inputs: Step[] = [];
  const profile: StrategyProfile = {
    id: 'teams', version: 1, create() {
      const manager = new BotManager('teams', {
        async step(input) {
          inputs.push(input);
          return { type: 'decision', actions: [], elapsedMs: 0, logs: [], squads: [
            { id: 'a', memberIds: ['one', 'gone'] }, { id: 'b', memberIds: ['one', 'two', 'dead'] },
          ] };
        },
        end() {},
      });
      return { managers: [manager], bot: manager.status };
    },
  };
  const agent = configureAgent([profile], profile.id)(() => undefined, () => {});
  const tick = async (sequence: number) => {
    const next = frame(sequence);
    const unit = next.world.soldiers.get('one')!;
    agent.receive({ ...next, world: { ...next.world, soldiers: new Map([
      ...next.world.soldiers, ['two', { ...unit, id: 'two' }],
      ['dead', { ...unit, id: 'dead', health: { current: 0, max: 10 } }],
    ]) } });
    await setImmediate();
  };
  const groups = [{ id: 'a', memberIds: ['one'] }, { id: 'b', memberIds: ['two'] }];
  await tick(1);
  assert.deepEqual(agent.squadMembership?.squads, groups);
  agent.takeOver('a', 'one');
  assert.deepEqual(agent.squadMembership?.squads, groups.slice(1));
  await tick(2);
  assert.deepEqual(inputs[1].snapshot.manualUnits, ['one']);
  assert.deepEqual(agent.squadMembership?.squads, groups.slice(1));
  agent.returnControl('a', 'one');
  await tick(3);
  assert.deepEqual(agent.squadMembership?.squads, groups);
  agent.receive({ matchId: 'a', world: null, reason: 'stale' });
  assert.deepEqual(agent.squadMembership?.squads, []);
  agent.close();
});

test('observation previews priority without sending, mode switch invalidates delayed work', async () => {
  const { agent, finish, sent } = setup();
  await setImmediate();
  finish[0]([move, train]);
  await setImmediate();
  assert.equal(agent.status.bot?.skipped.length, 1);
  assert.equal(sent.length, 0);
  agent.receive(frame(2));
  await setImmediate();
  agent.setMode('control', 'a');
  agent.receive(frame(3));
  finish[1]([move]);
  await setImmediate();
  assert.equal(sent.length, 0);
  agent.close();
});

test('pausing or losing observation resets event comparison, manual takeover leaves it intact', async () => {
  const { agent, steps, finish } = setup();
  for (let index = 0; index < 5; index++) {
    await setImmediate();
    assert.equal(!!steps[index].resetEvents, index > 1);
    finish[index]([]);
    await setImmediate();
    if (index === 0) agent.takeOver('a', 'one');
    if (index === 1) agent.receive({ world: null, matchId: 'a', reason: 'stale' });
    if (index === 2) agent.receive({ world: null, matchId: null, reason: 'disconnected' });
    if (index === 3) {
      agent.setMode('paused', 'a');
      agent.receive(frame(5));
      agent.setMode('observe', 'a');
    } else if (index < 3) agent.receive(frame(index + 2));
  }
  agent.close();
});

test('slow bot uses one worker call, revalidates on the latest frame and receives command feedback', async () => {
  const { agent, finish, steps, sent } = setup();
  await setImmediate();
  finish[0]([]);
  await setImmediate();
  agent.setMode('control', 'a');
  agent.receive(frame(2));
  agent.receive(frame(3));
  agent.receive(frame(4));
  await setImmediate();
  assert.equal(steps.length, 2);
  finish[1]([move, train]);
  await setImmediate();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].sequence, 4);
  const next = frame(5);
  next.world = { ...next.world, soldiers: new Map([['one', { ...next.world.soldiers.get('one')!, position: { x: 100, y: 0 } }]]) };
  agent.receive(next);
  await setImmediate();
  assert.deepEqual(steps[2].results.map(item => item.status), ['skipped', 'submitted', 'confirmed']);
  agent.close();
});

test('manual takeover, stale snapshot, pause and match switch discard delayed commands', async () => {
  for (const event of ['manual', 'building', 'pause', 'stale', 'match', 'changed']) {
    const { agent, finish, sent } = setup();
    await setImmediate();
    finish[0]([]);
    await setImmediate();
    agent.setMode('control', 'a');
    agent.receive(frame(2));
    await setImmediate();
    if (event === 'manual') agent.takeOver('a', 'one');
    if (event === 'building') agent.takeOverProduction('a', 'yard');
    if (event === 'pause') agent.setMode('paused', 'a');
    if (event === 'stale') agent.receive({ world: null, matchId: 'a', reason: 'stale' });
    if (event === 'match') agent.receive(frame(1, 'b'));
    if (event === 'changed') agent.receive(frame(18));
    finish[1]([event === 'building' ? train : move]);
    await setImmediate();
    assert.equal(sent.length, 0, event);
    agent.close();
  }
});

test('external module loads, worker faults and incompatible versions are isolated', async () => {
  const { agent, steps } = setup();
  await setImmediate();
  agent.close();
  const worker = new BotProcess(resolve('examples/hello-bot/dist/bot.cjs'));
  try {
    const reply = await worker.step(steps[0]);
    assert.deepEqual(reply.actions, [move]);
  } finally {
    worker.end();
  }
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-bot-'));
  try {
    for (const [code, message] of [
      ['static apiVersion=2; onStep(){}', /SDK v1/],
      ['static apiVersion=1; onStep(){throw Error("failed")}', /failed/],
      ['static apiVersion=1; onStep(){while(true){}}', /超时/],
    ] as const) {
      const entry = resolve(dir, 'entry.cjs');
      writeFileSync(entry, 'module.exports=class {' + code + '}');
      const broken = new BotProcess(entry, 100);
      await assert.rejects(broken.step(steps[0]), message);
      broken.end();
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('only leaving or switching a match emits a recorded end, never disconnect or host shutdown', async () => {
  for (const reason of ['leave', 'switch', 'stop', 'reload']) {
    const calls: boolean[] = [];
    const records: string[] = [];
    const profile: StrategyProfile = {
      id: 'end', version: 1,
      create() {
        const manager = new BotManager('end', {
          async step() { return { type: 'decision', actions: [], logs: [], elapsedMs: 0 }; },
          end(_results, ended) { calls.push(!!ended); },
        }, value => records.push('type' in value
          ? value.type === 'match_end' ? String(value.reason) : value.type : value.snapshot.matchId));
        return { managers: [manager], bot: manager.status };
      },
    };
    const agent = configureAgent([profile], profile.id)(async () => ({ kind: 'submitted' }), () => {});
    agent.receive(frame(1));
    await setImmediate();
    agent.receive({ world: null, matchId: null, reason: 'disconnected' });
    assert.equal(calls.length, 0);
    if (reason === 'switch') agent.receive(frame(1, 'b'));
    else if (reason === 'reload') agent.selectBot(profile, frame(2));
    else if (reason === 'leave') agent.receive({ world: null, matchId: null, reason: 'not_in_match' });
    else agent.close();
    const ended = reason === 'leave' || reason === 'switch';
    assert.deepEqual(calls, [ended]);
    assert.deepEqual(records, ended ? ['a', 'arbitration', reason === 'switch' ? 'match_changed' : 'left_match']
      : ['a', 'arbitration']);
    await setImmediate();
    agent.close();
  }
});

test('an uncertain production request stays blocked until its queue is observed', async () => {
  const { agent, finish, steps, sent } = setup('unknown');
  await setImmediate();
  finish[0]([]);
  await setImmediate();
  agent.setMode('control', 'a');
  agent.receive(frame(2));
  await setImmediate();
  finish[1]([train]);
  await setImmediate();
  agent.receive(frame(3));
  await setImmediate();
  assert.equal(steps[2].snapshot.producers[0].available, false);
  assert.equal(steps[2].results[0].status, 'unknown');
  finish[2]([train]);
  await setImmediate();
  assert.equal(sent.length, 1);
  const sample = frame(4);
  const production = sample.world.production!;
  const producer = production.producers.get('yard')!;
  sample.world = { ...sample.world, production: {
    ...production, producers: new Map([['yard', { ...producer, queue: ['javelin'] }]]),
  } };
  agent.receive(sample);
  await setImmediate();
  assert.equal(steps[3].results.at(-1)?.status, 'confirmed');
  agent.close();
});

test('public behaviors account for queue and budget, preserve priority and route around obstacles', async () => {
  const { agent, steps } = setup();
  await setImmediate();
  agent.close();
  const { snapshot } = steps[0];
  const production = autoReinforcement({ peacekeeper: 1, javelin: 1 });
  const behaviors = compose(production, sentry());
  assert.deepEqual(await behaviors.onStep(snapshot), [train, { type: 'hold_ground', unitId: 'one' }]);
  assert.equal(await production.onStep({ ...snapshot, economy: { ...snapshot.economy, credits: 799 } }), undefined);
  assert.equal(await production.onStep({ ...snapshot, economy: {
    ...snapshot.economy, queued: { peacekeeper: 0, javelin: 1 },
  } }), undefined);
  assert.deepEqual(nextStep({ x: 0, y: 0 }, { x: 200, y: 0 },
    { originX: 0, originY: 0, rows: ['.#.', '...'] }), { state: 'move', direction: 'up' });
});

test('opening waits for the selected yard to be ready and stops after placement', async () => {
  const { agent, steps } = setup();
  await setImmediate();
  agent.close();
  const { snapshot } = steps[0];
  const plan = { kind: 'barracks', position: { x: 150, y: 200, z: 0 } } as const;
  const behavior = opening([plan]);
  const yard = { id: 'base', available: true, costs: { barracks: 500 }, queue: [] };
  const world = { ...snapshot, yards: [yard], capabilities: { ...snapshot.capabilities, canBuild: true } };
  assert.deepEqual(await behavior.onStep(world), { type: 'build', buildingId: 'base', ...plan });
  const queue = [{ kind: plan.kind, ready: false }];
  assert.equal(await behavior.onStep({ ...world, yards: [{ ...yard, queue }] }), undefined);
  queue[0].ready = true;
  assert.deepEqual(await behavior.onStep({ ...world, yards: [{ ...yard, queue }] }), { type: 'place', buildingId: 'base', ...plan });
  assert.equal(await behavior.onStep({ ...world, structures: [plan] }), undefined);
});

test('invalid worker output pauses the Bot without sending commands', async () => {
  const { agent, finish, sent } = setup();
  await setImmediate();
  finish[0]([{ type: 'move', unitId: 'one', direction: 'invalid' } as unknown as Action]);
  await setImmediate();
  assert.equal(agent.status.mode, 'paused');
  assert.equal(agent.status.canControl, false);
  assert.match(agent.status.bot?.error ?? '', /无效/);
  assert.deepEqual(sent, []);
  agent.close();
});

test('switching and stopping desktop Bots invalidates late work while keeping takeover and command confirmation', async () => {
  const sent: Intent[] = [];
  const observed: string[] = [];
  const inputs: Step[] = [];
  const decisions: ((actions: Action[]) => void)[] = [];
  const ended: string[] = [];
  const agent = configureAgent()(async intent => {
    sent.push(intent);
    return { kind: 'submitted' };
  }, () => {}, Date.now, (_intent, update) => observed.push(update.state));
  function bot(name: string): StrategyProfile {
    return {
      id: 'external-bot', version: 1,
      create() {
        const manager = new BotManager(name, {
          step(input) {
            inputs.push(input);
            return new Promise<Decision>(resolve => decisions.push(actions => resolve({
              type: 'decision', actions, elapsedMs: 1, logs: [],
            })));
          },
          end() { ended.push(name); },
        });
        return { managers: [manager], bot: manager.status };
      },
    };
  }
  agent.receive(frame(1));
  agent.takeOverProduction('a', 'yard');
  agent.selectBot(bot('first'), frame(1));
  assert.equal(agent.status.mode, 'observe');
  await setImmediate();
  assert.equal(inputs[0].snapshot.producers[0].available, false);
  decisions[0]([move]);
  await setImmediate();

  agent.setMode('control', 'a');
  agent.receive(frame(2));
  await setImmediate();
  decisions[1]([move]);
  await setImmediate();
  assert.equal(sent.length, 1);

  agent.receive(frame(3));
  await setImmediate();
  agent.selectBot(bot('second'), frame(3));
  await setImmediate();
  assert.equal(agent.status.mode, 'observe');
  assert.equal(inputs[3].snapshot.producers[0].available, false);
  assert.deepEqual(ended, ['first']);
  decisions[2]([train]);
  decisions[3]([]);
  await setImmediate();
  assert.equal(sent.length, 1);

  const next = frame(4);
  const unit = next.world.soldiers.get('one')!;
  next.world = { ...next.world, soldiers: new Map([['one', { ...unit, position: { x: 100, y: 0 } }]]) };
  agent.receive(next);
  assert.ok(observed.includes('confirmed'));

  agent.takeOver('a', 'one');
  agent.selectBot(undefined, next);
  assert.equal(agent.status.mode, 'paused');
  assert.equal(agent.status.bot, undefined);
  assert.deepEqual(ended, ['first', 'second']);
  agent.close();
});
