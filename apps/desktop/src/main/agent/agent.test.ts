import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { LiveSession } from '@runtime/live-session';
import { MatchControl } from '@runtime/control';
import type { CommandHistoryChange } from '../../command-history';
import type { Feed, ProductionOrder, Snapshot } from '../../feed';
import { parseOpeningPlan } from '../../opening-plan';
import { defaultScriptSource, type ProductionInputV1, type ReinforcementGoalV1 } from '../../strategy-script';
import { validateDraft } from '../strategy-scripts/compiler';
import { evaluate } from '../strategy-scripts/program';
import type { PreparedScript } from '@runtime/core/managers/reinforcement-script-manager';
import { readFrame, sendIntent } from '@runtime/adapters/bridge-adapter';
import { CommandGate } from '@runtime/core/command-executor';
import type {
  AgentManager,
  ConstructionKind,
  Frame,
  InfantryKind,
  Intent,
  OpeningPlan,
  Soldier,
  StrategyProfile,
  Submission,
  TrainableUnitKind,
  WorldPoint,
  WorldView,
} from '@runtime/core/contracts';
import { OpeningRun } from '@runtime/core/opening-run';
import { BuildingManager } from '@runtime/core/managers/building-manager';
import { ScoutManager } from '@runtime/core/managers/scout-manager';
import { agentProfiles, configureAgent, createAgent } from '@runtime/index';
import { alliedBaseline, openingSteps } from '@runtime/strategies/allied-baseline';
import { assessCombat } from '@runtime/strategies/allied-baseline/combat-evaluator';
import { planReinforcements } from '@runtime/strategies/allied-baseline/production';
import { scoutPolicy } from '@runtime/strategies/allied-baseline/scout';
import { decideSquad, selectSquad, updateSquad } from '@runtime/strategies/allied-baseline/squad';
import { CommandJournal, manualCommandResult } from '../command-journal';
import { describeAgent, describeManual } from '../command-labels';
import { MatchRoster } from '../match-roster';
import { normalizeCallsign, spokenNumber, squadNames, unitNames } from '../roster-names';

function world(sequence: number, secondX = 25, matchId = 'one'): WorldView {
  const units: Soldier[] = [
    { id: 'lead', position: { x: 0, y: 0 }, stance: 'hold_ground', health: { current: 100, max: 100 } },
    { id: 'second', position: { x: secondX, y: 0 }, stance: 'hold_ground', health: { current: 100, max: 100 } },
  ];
  return {
    matchId,
    sequence,
    capturedAt: sequence * 500,
    soldiers: new Map(units.map(unit => [unit.id, unit])),
    visibleEnemies: [],
  };
}

function ready(sample: WorldView): Extract<Frame, { world: WorldView }> {
  return {
    matchId: sample.matchId,
    world: sample,
    canControl: true,
    canTrain: !!sample.production,
    canBuild: !!sample.construction,
  };
}

function assaultFrame(
  sequence: number,
  options: {
    missingDog?: boolean;
    queuedDog?: boolean;
    direct?: boolean;
    aggressive?: boolean;
    enemyX?: number;
    infantryCloser?: boolean;
    health?: { tank: number; infantry: number };
  } = {},
): Extract<Frame, { world: WorldView }> {
  const unit = (id: string, kind: TrainableUnitKind): [string, Soldier] => [
    id,
    {
      id,
      kind,
      position: { x: 0, y: 0 },
      stance: options.aggressive ? 'aggressive' : 'guard',
    },
  ];
  const enemyX = options.enemyX ?? 70;
  const world: WorldView = {
    matchId: 'one',
    sequence,
    capturedAt: sequence * 100,
    soldiers: new Map([
      unit('p1', 'peacekeeper'),
      unit('p2', 'peacekeeper'),
      unit('p3', 'peacekeeper'),
      unit('j1', 'javelin'),
      unit('j2', 'javelin'),
      unit('spare', 'peacekeeper'),
    ]),
    dedicatedScouts: new Map(
      options.missingDog ? [unit('d1', 'attack_dog')] : [unit('d1', 'attack_dog'), unit('d2', 'attack_dog')],
    ),
    visibleEnemies: [
      {
        playerId: 2,
        id: 'tank',
        targetKind: 'vehicle',
        position: { x: enemyX, y: 0 },
        health: { current: options.health?.tank ?? 1000, max: 1000 },
      },
      {
        playerId: 2,
        id: 'infantry',
        targetKind: 'infantry',
        position: { x: enemyX + (options.infantryCloser ? -5 : 5), y: 0 },
        health: { current: options.health?.infantry ?? 1000, max: 1000 },
      },
    ],
    production: {
      complete: true,
      credits: 1500,
      remainingQueueCost: 0,
      infantry: { peacekeeper: 4, javelin: 2 },
      producers: new Map([
        [
          'barracks',
          { id: 'barracks', options: new Map([['attack_dog', 200]]), queue: options.queuedDog ? ['attack_dog'] : [] },
        ],
      ]),
    },
  };
  return { ...ready(world), directAttack: options.direct ?? true };
}

test('assault waits for the full seven-unit composition and orders missing dogs once', async () => {
  const sent: Intent[] = [];
  const agent = configureAgent(agentProfiles, 'allied-assault')(
    async intent => {
      sent.push(intent);
      return { kind: 'submitted' };
    },
    () => {},
  );
  agent.receive(assaultFrame(1, { missingDog: true }));
  agent.setMode('observe', 'one');
  assert.equal(sent.length, 0);
  agent.setMode('control', 'one');
  agent.receive(assaultFrame(2, { missingDog: true }));
  assert.deepEqual(sent[0]?.action, { type: 'train', kind: 'attack_dog' });
  await Promise.resolve();
  agent.receive(assaultFrame(3, { missingDog: true, queuedDog: true }));
  assert.equal(sent.length, 1);
  agent.receive(assaultFrame(4));
  assert.equal(sent[1]?.action.type, 'attack');
  assert.deepEqual(agent.squadMembership?.squads[0].memberIds, ['p1', 'p2', 'p3', 'j1', 'j2', 'd1', 'd2']);
  agent.takeOver('one', 'd2');
  assert.equal(agent.squadMembership?.squads[0].memberIds.length, 6);
});

test('demo assault rotates all seven attackers and sends dogs only against infantry', async () => {
  const sent: Intent[] = [];
  const health = { tank: 1000, infantry: 1000 };
  const agent = configureAgent(agentProfiles, 'allied-assault')(
    async intent => {
      sent.push(intent);
      assert.equal(intent.action.type, 'attack');
      if (intent.action.targetId === 'tank') health.tank -= 20;
      else if (intent.action.targetId === 'infantry') health.infantry -= 20;
      return { kind: 'submitted' };
    },
    () => {},
  );
  agent.receive(assaultFrame(1, { health, infantryCloser: true }));
  agent.setMode('control', 'one');
  for (let sequence = 2; sequence <= 7; sequence++) {
    await Promise.resolve();
    agent.receive(assaultFrame(sequence, { health, infantryCloser: true }));
  }
  assert.deepEqual(
    sent.map(intent => 'unitId' in intent && intent.unitId),
    ['p1', 'p2', 'p3', 'j1', 'j2', 'd1', 'd2'],
  );
  assert.deepEqual(
    sent.slice(3, 5).map(intent => intent.action),
    [
      { type: 'attack', playerId: 2, targetId: 'tank' },
      { type: 'attack', playerId: 2, targetId: 'tank' },
    ],
  );
  assert.deepEqual(
    sent.slice(-2).map(intent => intent.action),
    [
      { type: 'attack', playerId: 2, targetId: 'infantry' },
      { type: 'attack', playerId: 2, targetId: 'infantry' },
    ],
  );
});

test('native assault uses aggressive stance and advances instead of requiring screen coordinates', () => {
  const sent: Intent[] = [];
  const agent = configureAgent(agentProfiles, 'allied-assault')(
    intent => {
      sent.push(intent);
      return undefined;
    },
    () => {},
  );
  agent.receive(assaultFrame(1, { direct: false, enemyX: 400 }));
  agent.setMode('control', 'one');
  assert.deepEqual(sent[0]?.action, { type: 'set_stance', stance: 'aggressive' });
  agent.receive(assaultFrame(2, { direct: false, aggressive: true, enemyX: 400 }));
  assert.deepEqual(sent[1]?.action, { type: 'move', direction: 'right' });
});

test('assault can start from the default strategy and stopping restores its paused setup', async () => {
  const sent: Intent[] = [];
  const agent = createAgent(
    async intent => {
      sent.push(intent);
      return { kind: 'submitted' };
    },
    () => {},
  );
  agent.receive(assaultFrame(1));
  assert.equal(agent.status.assault.canStart, true);
  agent.setReinforcements(true, 'one');
  agent.takeOver('one', 'd2');
  assert.equal(agent.setAssault(true, 'old-match').strategy?.id, 'allied-baseline');
  const active = agent.setAssault(true, 'one');
  assert.equal(active.assault.active, true);
  assert.equal(active.strategy?.id, 'allied-assault');
  assert.equal(active.mode, 'control');
  assert.deepEqual(sent[0]?.action, { type: 'train', kind: 'attack_dog' });
  assert.equal(agent.squadMembership?.squads[0].memberIds.includes('d2'), false);
  await Promise.resolve();

  agent.receive({ matchId: null, world: null, reason: 'disconnected' });
  const stopped = agent.setAssault(false, null);
  assert.equal(stopped.assault.active, false);
  assert.equal(stopped.mode, 'paused');
  assert.equal(stopped.strategy?.id, 'allied-baseline');
  assert.equal(stopped.reinforcement.enabled, true);
  agent.receive(assaultFrame(2, { queuedDog: true }));
  assert.equal(sent.length, 1);
  assert.equal(agent.status.mode, 'paused');
});

test('assault waits for a new snapshot when the default strategy already issued an order', async () => {
  const sent: Intent[] = [];
  const agent = createAgent(
    async intent => {
      sent.push(intent);
      return { kind: 'submitted' };
    },
    () => {},
  );
  agent.receive(assaultFrame(1));
  agent.setMode('control', 'one');
  assert.equal(sent[0].action.type, 'move');
  const active = agent.setAssault(true, 'one');
  assert.equal(active.assault.active, true);
  assert.equal(sent.length, 1);
  await Promise.resolve();
  agent.receive(assaultFrame(2));
  assert.equal(sent[1]?.action.type, 'attack');
  agent.receive({ matchId: null, world: null, reason: 'not_in_match' });
  assert.equal(agent.status.assault.active, false);
  assert.equal(agent.status.assault.canStart, false);
});

test('observation proposes a move, then active mode waits for its effect', async () => {
  const sent: Intent[] = [];
  let resolve!: (result: Submission) => void;
  const result = new Promise<Submission>(reply => {
    resolve = reply;
  });
  const runtime = createAgent(
    intent => {
      sent.push(intent);
      return result;
    },
    () => {},
    () => 0,
  );
  runtime.receive(ready(world(1)));
  assert.equal(runtime.setMode('observe', 'one').nextAction, 'move');
  runtime.receive(ready(world(2)));
  assert.equal(sent.length, 0);
  runtime.setMode('control', 'one');
  runtime.receive(ready(world(2)));
  assert.equal(sent.length, 0);
  runtime.receive(ready(world(3)));
  runtime.receive(ready(world(4, 125)));
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].action, { type: 'move', direction: 'right' });
  assert.equal(runtime.status.command?.state, 'sending');
  resolve({ kind: 'submitted', sequence: 4 });
  await result;
  assert.equal(runtime.status.command?.state, 'observed');
  assert.equal(runtime.status.phase, 'hold');
});

test('manual takeover persists even after all members have been released', () => {
  const sent: Intent[] = [];
  const runtime = createAgent(
    intent => {
      sent.push(intent);
      return undefined;
    },
    () => {},
  );
  runtime.receive(ready(world(1)));
  assert.equal(runtime.setMode('observe', 'one').squadSize, 2);
  runtime.takeOver('one', 'second');
  runtime.takeOver('one', 'lead');
  runtime.receive(ready(world(2)));
  assert.equal(runtime.setMode('control', 'one').squadSize, 0);
  assert.equal(sent.length, 0);
  runtime.setMode('paused', null);
  assert.equal(runtime.setMode('observe', 'one').squadSize, 2);
});

test('stale data stops dispatch and a new match discards late feedback', async () => {
  let resolve!: (result: Submission) => void;
  const result = new Promise<Submission>(reply => {
    resolve = reply;
  });
  const sent: Intent[] = [];
  const runtime = createAgent(
    intent => {
      sent.push(intent);
      return result;
    },
    () => {},
  );
  runtime.receive(ready(world(1)));
  runtime.setMode('control', 'one');
  runtime.receive({ matchId: 'one', world: null, reason: 'stale' });
  assert.equal(runtime.status.canControl, false);
  assert.equal(sent.length, 1);
  runtime.receive({ matchId: null, world: null, reason: 'not_in_match' });
  runtime.receive(ready(world(1, 25, 'two')));
  resolve({ kind: 'submitted' });
  await result;
  assert.equal(runtime.status.mode, 'paused');
  assert.equal(runtime.status.command, null);
  assert.equal(runtime.setMode('control', 'one').mode, 'paused');
});

test('a command with unknown effect parks its unit until the squad restarts', async () => {
  let now = 0;
  const sent: Intent[] = [];
  const runtime = createAgent(
    intent => {
      sent.push(intent);
      return Promise.resolve({ kind: 'unknown' });
    },
    () => {},
    () => now,
  );
  runtime.receive(ready(world(1)));
  runtime.setMode('control', 'one');
  await Promise.resolve();
  now = 3600;
  runtime.receive(ready(world(2)));
  runtime.receive(ready(world(3)));
  assert.equal(sent.length, 1);
  assert.equal(runtime.status.command?.state, 'unknown');
  runtime.setMode('paused', null);
  runtime.setMode('control', 'one');
  assert.equal(sent.length, 2);
});

test('local strength can trigger withdrawal with a hold-off before rallying again', () => {
  const start = world(1);
  const members = selectSquad(start);
  const front = world(2, 125);
  const enemies = Array.from({ length: 3 }, () => ({
    position: { x: 130, y: 0 },
    health: { current: 100, max: 100 },
  }));
  const retreat = decideSquad({ ...front, visibleEnemies: enemies }, members, 0, new Set(), assessCombat);
  assert.equal(retreat.phase, 'retreat');
  assert.deepEqual(retreat.next?.action, { type: 'move', direction: 'left' });
  assert.equal(decideSquad(world(3), members, retreat.retreatUntil, new Set(), assessCombat).phase, 'retreat');
  assert.equal(decideSquad(world(12), members, retreat.retreatUntil, new Set(), assessCombat).phase, 'rally');
});

test('queued manual input gets the command slot before the agent', async () => {
  const gate = new CommandGate();
  let release!: (result: Submission) => void;
  const pending = new Promise<Submission>(resolve => {
    release = resolve;
  });
  const events: string[] = [];
  const auto = gate.agent(() => pending);
  const manual = gate.manual(async () => {
    events.push('manual');
    return 'sent';
  }, 'busy');
  assert.equal(
    gate.agent(async () => ({ kind: 'submitted' })),
    undefined,
  );
  assert.equal(await gate.manual(async () => 'unexpected', 'busy'), 'busy');
  release({ kind: 'submitted' });
  assert.deepEqual(await auto, { kind: 'submitted' });
  assert.equal(await manual, 'sent');
  assert.deepEqual(events, ['manual']);
});

function desktopSession(t: TestContext, confirmTakeover?: () => Promise<boolean>) {
  let offline = false;
  const errors: string[] = [];
  const live = new LiveSession({
    createAgent,
    offline: () => offline,
    onStatus() {},
    onControlError: reason => errors.push(reason),
    confirmTakeover,
  });
  t.after(async () => {
    await live.close();
  });
  const units = ['lead', 'second'].map((instanceId, i) =>
    rosterUnit(instanceId, {
      position: { x: i * 25, y: 0, z: 0 },
      control: { instanceId, stance: 'hold_ground' },
    }),
  );
  t.mock.getter(live.client, 'feed', () =>
    rosterFeed(rosterSnapshot(1, units, { capturedAt: new Date().toISOString() })),
  );
  live.agent.receive(live.frame());
  return {
    live,
    errors,
    setOffline(value: boolean) {
      offline = value;
      if (value) live.pause();
    },
  };
}

test('an offline operation cancels queued manual input even if it finishes before the preceding order', async t => {
  const { live, setOffline, errors } = desktopSession(t);
  const requests: string[] = [];
  let finish!: (result: Response) => void;
  const sending = new Promise<Response>(resolve => {
    finish = resolve;
  });
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    if (url.endsWith('/v1/control')) {
      requests.push(body.action);
      if (body.action === 'release') return new Response(null, { status: 204 });
      return Response.json({ matchId: 'one', leaseId: 'active' });
    }
    requests.push(new Headers(options.headers).get('X-RA3-Control') ?? 'missing');
    return sending;
  });
  const enabled = await live.enable('one', () => live.agent.setMode('control', 'one'));
  assert.equal(enabled.mode, 'control');
  assert.deepEqual(requests, ['acquire', 'active']);
  const run = async () => {
    requests.push('manual');
    return 'sent';
  };
  const queued = live.manual('one', run, 'busy');
  setOffline(true);
  assert.equal(await live.manual('one', run, 'busy'), 'busy');
  setOffline(false);
  finish(Response.json({ sequence: 2 }));
  assert.equal(await queued, 'busy');
  assert.deepEqual(requests, ['acquire', 'active', 'release']);
  assert.equal(await live.manual('other', run, 'busy'), 'busy');
  assert.equal(await live.manual('one', run, 'busy'), 'sent');
  assert.deepEqual(requests.slice(3), ['acquire', 'manual', 'release']);
  assert.deepEqual(errors, []);
});

test('desktop takeover uses the confirmed conflict only and cancels pending consent on pause', async t => {
  let pause = false;
  const { live, errors } = desktopSession(t, async () => {
    if (pause) live.pause();
    return true;
  });
  const requests: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    requests.push(body);
    if (body.action === 'acquire')
      return Response.json({ reason: 'control_busy', conflictId: 'first' }, { status: 409 });
    if (body.action === 'release') return new Response(null, { status: 204 });
    return Response.json({ matchId: 'one', leaseId: 'new' });
  });
  const run = async () => live.client.control.token('one') ?? 'missing';
  assert.equal(await live.manual('one', run, 'busy'), 'new');
  assert.deepEqual(requests, [
    { action: 'acquire', matchId: 'one' },
    { action: 'take_over', matchId: 'one', conflictId: 'first' },
    { action: 'release', matchId: 'one', leaseId: 'new' },
  ]);
  pause = true;
  assert.equal(await live.manual('one', run, 'busy'), 'busy');
  assert.equal(requests.length, 4);
  assert.deepEqual(errors, []);
});

test('an acquisition that completes after entering offline mode is returned without starting control', async t => {
  const { live, setOffline, errors } = desktopSession(t);
  const requests: string[] = [];
  let grant!: () => void;
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const request = JSON.parse(String(options.body));
    requests.push(request.action);
    if (request.action === 'release') return new Response(null, { status: 204 });
    await new Promise<void>(resolve => {
      grant = resolve;
    });
    return Response.json({ matchId: 'one', leaseId: 'late' });
  });
  const enabling = live.enable('one', () => assert.fail('cancelled command gained control'));
  setOffline(true);
  setOffline(false);
  grant();
  assert.equal((await enabling).mode, 'paused');
  assert.deepEqual(requests, ['acquire', 'release']);
  assert.deepEqual(errors, []);
  assert.equal(live.client.control.token('one'), undefined);
});

test('closing the live session waits for the last worker and surfaces its cleanup error', async () => {
  const errors: unknown[] = [];
  const live = new LiveSession({
    createAgent,
    onStatus() {},
    onControlError: assert.fail,
    onCleanupError: error => errors.push(error),
  });
  let fail!: (error: Error) => void;
  live.trackCleanup(
    new Promise<void>((_, reject) => {
      fail = reject;
    }),
  );
  const closing = live.close();
  const failure = new Error('cleanup failed');
  setImmediate(() => fail(failure));
  await closing;
  assert.deepEqual(errors, [failure]);
});

test('an old heartbeat cannot revoke a newer lease, and loss of the current lease stops its host once', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  let number = 0;
  const lost: string[] = [];
  let finish!: () => void;
  const control = new MatchControl(
    async request => {
      if (request.action === 'renew') {
        await new Promise<void>(resolve => {
          finish = resolve;
        });
        return { ok: false, reason: 'control_lost' };
      }
      return {
        ok: true,
        lease: { matchId: request.matchId, leaseId: request.action === 'acquire' ? String(++number) : 'old' },
      };
    },
    reason => lost.push(reason),
  );
  await control.acquire('one');
  now += 1100;
  control.observe('one');
  control.release();
  await control.acquire('one');
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(control.token('one'), '2');
  assert.deepEqual(lost, []);
  now += 1100;
  control.observe('one');
  finish();
  await new Promise(resolve => setImmediate(resolve));
  control.reject('2', 'control_lost');
  assert.deepEqual(lost, ['control_lost']);
  assert.equal(control.token('one'), undefined);
});

test('Bridge adapter filters hidden enemies and rejects intents from superseded snapshots', async () => {
  const snapshot: Snapshot = {
    matchId: 'one',
    sequence: 2,
    capturedAt: new Date(500).toISOString(),
    freshness: 'fresh',
    player: { id: 1, credits: 500 },
    unitCount: 1,
    units: [
      {
        typeId: 'Peacekeeper',
        name: 'Peacekeeper',
        position: { x: 0, y: 0, z: 0 },
        control: { instanceId: 'second', stance: 'guard' },
      },
    ],
    enemies: [
      {
        playerId: 2,
        unitCount: 3,
        units: (['hidden', 'unknown', 'visible'] as const).map(localVisibility => ({
          typeId: 'tank',
          name: 'Tank',
          position: { x: 25, y: 0, z: 0 },
          localVisibility,
        })),
      },
    ],
  };
  const feed: Feed = {
    connection: 'connected',
    sound: null,
    snapshotReason: null,
    snapshot,
    status: {
      source: 'demo',
      gameBuild: 'demo-ra3',
      buildSupport: 'supported',
      gamePhase: 'in_match',
      snapshotState: 'fresh',
      matchId: 'one',
    },
  };
  const frame = readFrame(feed, 750, false);
  assert.ok(frame.world);
  assert.equal(frame.world.visibleEnemies.length, 1);
  assert.equal(frame.canControl, true);
  assert.equal(readFrame(feed, 3000, false).world, null);
  let calls = 0;
  const client = {
    feed,
    async orderUnit() {
      ++calls;
      return { ok: true, receipt: { sequence: 3 } } as const;
    },
    async orderNativeUnit() {
      throw new Error('wrong source');
    },
    async orderProduction() {
      throw new Error('wrong action');
    },
  };
  const intent = {
    matchId: 'one',
    sequence: 1,
    unitId: 'second',
    action: { type: 'hold_ground' },
    reason: 'holding',
  } as const;
  assert.deepEqual(await sendIntent(client, intent, 750, false), { kind: 'busy', reason: 'snapshot_changed' });
  assert.equal(calls, 0);
  assert.deepEqual(await sendIntent(client, { ...intent, sequence: 2 }, 750, false), {
    kind: 'submitted',
    sequence: 3,
  });
});

function productionWorld(sequence: number, secondQueue: readonly InfantryKind[] = []): WorldView {
  const options = new Map<InfantryKind, number>([
    ['peacekeeper', 200],
    ['javelin', 300],
  ]);
  return {
    ...world(sequence),
    production: {
      complete: true,
      credits: 1000,
      remainingQueueCost: 200,
      infantry: { peacekeeper: 2, javelin: 2 },
      producers: new Map([
        ['west', { id: 'west', options, queue: ['peacekeeper'] }],
        ['east', { id: 'east', options, queue: secondQueue }],
      ]),
    },
  };
}

test('reinforcement counts existing queues, preserves the cash reserve and requires readable data', () => {
  const sample = productionWorld(1);
  const none = new Set<string>();
  const plan = planReinforcements(sample, none);
  assert.deepEqual(plan, {
    state: 'ready',
    intent: { matchId: 'one', sequence: 1, buildingId: 'east', action: { type: 'train', kind: 'javelin' } },
  });
  assert.equal(planReinforcements(productionWorld(2, ['javelin']), none).state, 'target_met');
  assert.equal(planReinforcements(sample, new Set(['east'])).state, 'waiting_for_queue');
  const production = sample.production!;
  assert.equal(
    planReinforcements({ ...sample, production: { ...production, credits: 999 } }, none).state,
    'insufficient_funds',
  );
  assert.equal(
    planReinforcements({ ...sample, production: { ...production, complete: false } }, none).state,
    'data_unavailable',
  );
  const unreadable = { ...production.producers.get('west')!, queue: null };
  const producers = new Map(production.producers).set('west', unreadable);
  assert.equal(
    planReinforcements({ ...sample, production: { ...production, producers } }, none).state,
    'data_unavailable',
  );
});

test('production waits for the producer and receipt sequence without blocking squad decisions', async () => {
  const sent: Intent[] = [];
  const changes: CommandHistoryChange[] = [];
  const journal = new CommandJournal(
    change => changes.push(change),
    () => 0,
  );
  const ids = new WeakMap<Intent, number>();
  journal.setMatch('one');
  const runtime = createAgent(
    async intent => {
      sent.push(intent);
      return { kind: 'submitted', sequence: 'buildingId' in intent ? 4 : undefined };
    },
    () => {},
    () => 0,
    (intent, update) => {
      if (!('buildingId' in intent)) return;
      if (update.state === 'sending') {
        const id = journal.add(
          { matchId: intent.matchId, source: 'agent', target: intent.buildingId, action: 'train' },
          update,
        );
        if (id !== undefined) ids.set(intent, id);
      } else {
        journal.update(ids.get(intent), update);
      }
    },
  );
  runtime.receive(ready(productionWorld(1)));
  assert.equal(runtime.status.reinforcement.enabled, false);
  runtime.setReinforcements(true, 'one');
  runtime.setMode('observe', 'one');
  assert.equal(runtime.status.reinforcement.next, 'javelin');
  assert.equal(sent.length, 0);
  runtime.setMode('control', 'one');
  runtime.receive(ready(productionWorld(2)));
  await Promise.resolve();
  assert.deepEqual(
    sent.map(intent => intent.action.type),
    ['train'],
  );
  runtime.receive(ready(productionWorld(3, ['javelin'])));
  assert.deepEqual(
    sent.map(intent => intent.action.type),
    ['train', 'move'],
  );
  assert.equal(runtime.status.reinforcement.command?.state, 'submitted');
  runtime.receive(ready(productionWorld(4, ['javelin'])));
  assert.equal(runtime.status.reinforcement.command?.state, 'observed');
  assert.equal(runtime.status.reinforcement.state, 'target_met');
  assert.deepEqual(
    journal.read().entries.map(({ id, state }) => [id, state]),
    [[1, 'confirmed']],
  );
  assert.deepEqual(
    changes.flatMap(change => (change.type === 'entry' ? [[change.entry.id, change.entry.state]] : [])),
    [
      [1, 'sending'],
      [1, 'submitted'],
      [1, 'confirmed'],
    ],
  );
  assert.equal(sent.filter(intent => 'buildingId' in intent).length, 1);
  runtime.receive(ready({ ...productionWorld(1), matchId: 'two' }));
  assert.equal(runtime.status.reinforcement.enabled, false);
});

test('manual producer control and an unknown training outcome suppress automatic retries', async () => {
  let now = 0;
  const builds: string[] = [];
  const runtime = createAgent(
    async intent => {
      if ('buildingId' in intent) builds.push(intent.buildingId);
      return { kind: 'unknown' };
    },
    () => {},
    () => now,
  );
  runtime.receive(ready(productionWorld(1)));
  runtime.setReinforcements(true, 'one');
  runtime.takeOverProduction('one', 'east');
  runtime.setMode('control', 'one');
  assert.equal(runtime.status.reinforcement.state, 'waiting_for_queue');
  const sample = productionWorld(2);
  const production = sample.production!;
  const producers = new Map(production.producers).set('west', { ...production.producers.get('west')!, queue: [] });
  const idle = { ...sample, production: { ...production, producers } };
  runtime.receive(ready(idle));
  assert.deepEqual(builds, ['west']);
  await Promise.resolve();
  now = 3600;
  runtime.receive(ready({ ...idle, sequence: 3 }));
  runtime.receive(ready({ ...idle, sequence: 4 }));
  assert.deepEqual(builds, ['west']);
  assert.equal(runtime.status.reinforcement.state, 'unknown');
  runtime.setMode('paused', null);
  runtime.setMode('control', 'one');
  assert.deepEqual(builds, ['west']);
});

test('native training maps the infantry goal to the advertised template and preserves the receipt', async () => {
  const snapshot: Snapshot = {
    matchId: 'one',
    sequence: 2,
    capturedAt: new Date(500).toISOString(),
    freshness: 'fresh',
    player: { id: 1, credits: 3000 },
    unitCount: 0,
    units: [],
    buildings: [
      {
        instanceId: '42',
        typeId: '0x509BD329',
        name: 'Barracks',
        position: { x: 0, y: 0, z: 0 },
        health: null,
        production: [],
        trainable: [{ typeId: '0x9C5D3BB8', name: 'Javelin', cost: 300 }],
      },
    ],
  };
  const feed: Feed = {
    connection: 'connected',
    sound: null,
    snapshotReason: null,
    snapshot,
    status: {
      source: 'native',
      gameBuild: 'Steam',
      buildSupport: 'supported',
      gamePhase: 'in_match',
      snapshotState: 'fresh',
      matchId: 'one',
    },
  };
  const orders: ProductionOrder[] = [];
  const client = {
    feed,
    async orderUnit() {
      throw new Error('wrong action');
    },
    async orderNativeUnit() {
      throw new Error('wrong action');
    },
    async orderProduction(order: ProductionOrder) {
      orders.push(order);
      return { ok: true, receipt: { sequence: 3 } } as const;
    },
  };
  const intent = { matchId: 'one', sequence: 2, buildingId: '42', action: { type: 'train', kind: 'javelin' } } as const;
  assert.deepEqual(await sendIntent(client, intent, 750, false), {
    kind: 'unavailable',
    reason: 'production_unavailable',
  });
  assert.deepEqual(await sendIntent(client, intent, 750, true), { kind: 'submitted', sequence: 3 });
  assert.deepEqual(orders, [{ matchId: 'one', buildingId: '42', action: { type: 'train', typeId: '0x9C5D3BB8' } }]);
});

test('reserves fill confirmed vacancies without replacing contained or manually controlled units', () => {
  const start = world(1);
  const members = selectSquad(start);
  const soldiers = new Map(start.soldiers);
  soldiers.delete('second');
  for (const [id, x] of [
    ['remote', 900],
    ['manual', 110],
    ['reserve', 155],
  ] as const) {
    soldiers.set(id, { id, position: { x, y: 0 }, stance: 'guard' });
  }
  const manual = new Set(['manual']);
  const contained = { ...start, soldiers, infantryRoster: new Set([...soldiers.keys(), 'second']) };
  assert.deepEqual(updateSquad(contained, members, manual, true), members);
  const missing = { ...contained, infantryRoster: new Set(soldiers.keys()) };
  const first = updateSquad(missing, members, manual, true);
  assert.equal(first[1].id, 'second');
  assert.equal(updateSquad({ ...missing, infantryRoster: undefined }, first, manual, true)[1].missing, undefined);
  assert.equal(updateSquad(missing, first, manual, false)[1].id, 'second');
  const replaced = updateSquad(missing, first, manual, true);
  assert.deepEqual(replaced[1], { id: 'reserve', home: { x: 155, y: 0 }, rally: members[1].rally });
});

test('destination orders skip moving members and keep a patrol waypoint until arrival', () => {
  const target = { x: 100, y: 0 };
  const sample: WorldView = {
    ...world(1),
    source: 'demo',
    navigationGrid: { originX: 0, originY: 0, rows: ['....', '....'] },
  };
  const moving: WorldView = { ...sample, sequence: 2, movements: new Map([['lead', { state: 'moving', target }]]) };
  const members = selectSquad(sample).map((member, index) => ({ ...member, rally: { x: 100 + index * 100, y: 0 } }));
  const decision = decideSquad(moving, members, 0, new Set(), assessCombat);
  assert.equal(decision.next?.unitId, 'second');
  assert.deepEqual(decision.next?.action, { type: 'move', target: { x: 200, y: 0 } });
  const patrol = new ScoutManager(scoutPolicy);
  patrol.start();
  assert.deepEqual(patrol.step(sample, new Set())?.action, { type: 'move', target });
  assert.equal(patrol.step(moving, new Set()), undefined);
  assert.equal(patrol.progress.visited, 0);
  assert.equal(patrol.progress.state, 'patrolling');
});

test('a scout prefers the dog and completes one circuit back to its starting position', () => {
  const patrol = new ScoutManager(scoutPolicy);
  const reserved = new Set(['lead', 'second']);
  patrol.start();
  assert.equal(patrol.step(world(1), reserved), undefined);
  assert.equal(patrol.progress.state, 'waiting_for_unit');
  const scoutWorld = (seq: number, x: number, y: number): WorldView => ({
    ...world(seq),
    soldiers: new Map(world(seq).soldiers).set('spare', { id: 'spare', position: { x: 0, y: 0 } }),
    dedicatedScouts: new Map([['dog', { id: 'dog', name: '警犬', position: { x, y } }]]),
  });
  const locations = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
    [0, 0],
  ];
  const moves = locations.map(([x, y], index) => patrol.step(scoutWorld(index + 2, x, y), reserved));
  assert.deepEqual(
    moves.map(move => move?.action.direction),
    ['right', 'up', 'left', 'down', undefined],
  );
  assert.ok(moves.slice(0, 4).every(move => move?.unitId === 'dog'));
  assert.equal(moves[3]?.reason, 'scout_return');
  assert.equal(patrol.progress.state, 'completed');
  assert.equal(patrol.progress.visited, 3);
  assert.equal(patrol.assignedUnit, undefined);
});

test('a scout returns immediately on verified contact and does not resume the outbound route', () => {
  const patrol = new ScoutManager(scoutPolicy);
  patrol.start();
  const reserved = new Set(['lead']);
  const initial = world(1, 0);
  assert.equal(patrol.step(initial, reserved)?.action.direction, 'right');
  const nearby = { ...world(2, 100), visibleEnemies: [{ position: { x: 250, y: 100 } }] };
  const retreat = patrol.step(nearby, reserved);
  assert.equal(retreat?.action.direction, 'left');
  assert.equal(retreat?.reason, 'scout_return');
  assert.equal(patrol.progress.returnReason, 'enemy_contact');
  assert.equal(patrol.step(world(3, 100), reserved)?.reason, 'scout_return');
  patrol.step(world(4, 0), reserved);
  assert.equal(patrol.progress.state, 'completed');
});

test('scouting recovers from a transient missing unit and expires a lost assignment', () => {
  const patrol = new ScoutManager(scoutPolicy);
  patrol.start();
  const reserved = new Set(['lead']);
  const missing = (seq: number) => ({ ...world(seq), soldiers: new Map() });
  patrol.step(world(1, 0), reserved);
  assert.equal(patrol.step(missing(2), reserved), undefined);
  assert.equal(patrol.progress.state, 'unit_unavailable');
  assert.equal(patrol.step(world(3, 100), reserved)?.action.direction, 'up');
  patrol.step(missing(4), reserved);
  patrol.step(missing(12), reserved);
  assert.equal(patrol.progress.state, 'lost');
  assert.equal(patrol.assignedUnit, undefined);
});

test('a scout is unavailable to fill a squad vacancy and a manual order releases only the scout', async () => {
  const sent: Intent[] = [];
  const runtime = createAgent(
    async intent => {
      sent.push(intent);
      return { kind: 'submitted' };
    },
    () => {},
    () => 0,
  );
  const readyWorld = (seq: number, loseDefender = false, scoutX = 160): WorldView => {
    const sample = productionWorld(seq, ['javelin']);
    const soldiers = new Map(world(seq, 100).soldiers);
    soldiers.set('third', { id: 'third', position: { x: -100, y: 0 }, stance: 'hold_ground' });
    soldiers.set('reserve', { id: 'reserve', position: { x: scoutX, y: 0 } });
    if (loseDefender) soldiers.delete('second');
    return { ...sample, soldiers, infantryRoster: new Set(soldiers.keys()) };
  };
  runtime.receive(ready(readyWorld(1)));
  runtime.setReinforcements(true, 'one');
  runtime.setScouting(true, 'one');
  runtime.setMode('observe', 'one');
  assert.equal(runtime.status.scouting.state, 'patrolling');
  assert.equal(runtime.status.squadSize, 3);
  assert.equal(sent.length, 0);
  runtime.setMode('control', 'one');
  runtime.receive(ready(readyWorld(2, true)));
  await Promise.resolve();
  assert.equal(sent[0] && 'unitId' in sent[0] && sent[0].unitId, 'reserve');
  runtime.receive(ready(readyWorld(3, true, 260)));
  assert.equal(runtime.status.scouting.visited, 1);
  assert.equal(runtime.status.squadSize, 2);
  runtime.takeOver('one', 'reserve');
  assert.equal(runtime.status.scouting.state, 'manual');
  assert.equal(runtime.status.reinforcement.enabled, true);
  runtime.receive(ready(readyWorld(4, true, 260)));
  assert.equal(runtime.status.squadSize, 2);
  assert.equal(sent.filter(intent => 'unitId' in intent && intent.unitId === 'reserve').length, 2);
});

test('scouting stops on an unconfirmed step and resets on the next match', async () => {
  let now = 0;
  const sent: Intent[] = [];
  const runtime = createAgent(
    async intent => {
      sent.push(intent);
      return { kind: 'unknown' };
    },
    () => {},
    () => now,
  );
  const withDog = (seq: number, matchId = 'one') => ({
    ...world(seq, 100, matchId),
    dedicatedScouts: new Map([['dog', { id: 'dog', position: { x: 0, y: 0 } }]]),
  });
  runtime.receive(ready(withDog(1)));
  runtime.setScouting(true, 'one');
  runtime.setMode('control', 'one');
  await Promise.resolve();
  runtime.receive({ matchId: 'one', world: null, reason: 'stale' });
  assert.equal(runtime.status.scouting.state, 'paused');
  now = 3600;
  runtime.receive(ready(withDog(2)));
  assert.equal(runtime.status.scouting.state, 'blocked');
  assert.equal(sent.length, 1);
  runtime.receive(ready(withDog(1, 'two')));
  assert.equal(runtime.status.scouting.state, 'idle');
  assert.equal(runtime.status.mode, 'paused');
});

const opening = {
  yardId: '42',
  locations: {
    power_plant: { x: 200, y: 100, z: 10 },
    barracks: { x: 350, y: 100, z: 10 },
    refinery: { x: 500, y: 100, z: 10 },
  },
} as const satisfies OpeningPlan;

function constructionWorld(
  sequence: number,
  queue: readonly { kind: ConstructionKind | null; ready: boolean }[] = [],
  owned: readonly { kind: ConstructionKind; position: WorldPoint }[] = [],
): WorldView {
  const sample = productionWorld(sequence);
  return {
    ...sample,
    soldiers: new Map(),
    construction: {
      complete: true,
      owned,
      yards: new Map([
        [
          '42',
          {
            id: '42',
            position: { x: 100, y: 100, z: 10 },
            queue,
            costs: new Map([
              ['power_plant', 800],
              ['barracks', 500],
              ['refinery', 2000],
            ]),
          },
        ],
      ]),
    },
  };
}

test('opening configuration requires finite coordinates and distinct ground positions', () => {
  assert.deepEqual(parseOpeningPlan(opening, openingSteps), opening);
  assert.equal(
    parseOpeningPlan(
      { ...opening, locations: { ...opening.locations, refinery: { x: Infinity, y: 1, z: 2 } } },
      openingSteps,
    ),
    undefined,
  );
  assert.equal(
    parseOpeningPlan(
      {
        ...opening,
        locations: { ...opening.locations, refinery: { ...opening.locations.barracks, z: 5 } },
      },
      openingSteps,
    ),
    undefined,
  );
  assert.equal(parseOpeningPlan({ ...opening, locations: {} }, openingSteps), undefined);
});

test('saving for an opening refinery delays discretionary training', () => {
  const sent: Intent[] = [];
  const runtime = createAgent(
    intent => {
      sent.push(intent);
      return undefined;
    },
    () => {},
  );
  const owned = openingSteps.slice(0, 2).map(({ kind }) => ({ kind, position: opening.locations[kind] }));
  runtime.receive(ready(constructionWorld(1, [], owned)));
  runtime.setReinforcements(true, 'one');
  runtime.setOpening(opening, 'one');
  runtime.setMode('control', 'one');
  assert.equal(runtime.status.opening.state, 'waiting_for_funds');
  assert.equal(runtime.status.reinforcement.state, 'waiting_for_opening');
  assert.deepEqual(sent, []);
});

test('opening waits for funds, skips existing milestones and holds while another item occupies the yard', () => {
  const planner = new OpeningRun(opening, openingSteps, new BuildingManager());
  const sample = constructionWorld(1);
  assert.equal(
    planner.step({ ...sample, production: { ...sample.production!, credits: 999 } }).state,
    'waiting_for_funds',
  );
  const ownPower = [{ kind: 'power_plant', position: opening.locations.power_plant }] as const;
  assert.equal(planner.step(constructionWorld(2, [{ kind: null, ready: true }], ownPower)).state, 'waiting_for_queue');
  const next = planner.step(constructionWorld(3));
  assert.deepEqual(next.intent?.action, { type: 'build', kind: 'barracks' });
});

test('opening waits for its queue receipt, ready-to-place and observed placement before advancing', async () => {
  const sent: Intent[] = [];
  const runtime = createAgent(
    async intent => {
      sent.push(intent);
      return { kind: 'submitted', sequence: intent.sequence + 2 };
    },
    () => {},
    () => 0,
  );
  const emit = (
    sequence: number,
    queue?: Parameters<typeof constructionWorld>[1],
    owned?: Parameters<typeof constructionWorld>[2],
  ) => {
    runtime.receive({ ...ready(constructionWorld(sequence, queue, owned)), canControl: false, canTrain: false });
  };
  emit(1);
  assert.equal(runtime.setOpening(opening, 'old').opening.configured, false);
  runtime.setOpening(opening, 'one');
  assert.equal(runtime.setMode('observe', 'one').opening.state, 'ready_to_build');
  assert.equal(sent.length, 0);
  runtime.setMode('control', 'one');
  emit(2);
  await Promise.resolve();
  assert.deepEqual(sent[0].action, { type: 'build', kind: 'power_plant' });
  emit(3, [{ kind: 'power_plant', ready: true }]);
  assert.equal(sent.length, 1);
  emit(4, [{ kind: 'power_plant', ready: false }]);
  assert.equal(runtime.status.opening.state, 'building');
  emit(5, [{ kind: 'power_plant', ready: true }]);
  await Promise.resolve();
  assert.deepEqual(sent[1].action, { type: 'place', kind: 'power_plant', position: opening.locations.power_plant });
  emit(6, []);
  emit(7, [], [{ kind: 'power_plant', position: { x: 1000, y: 3000, z: 10 } }]);
  assert.equal(sent.length, 2);
  emit(8, [], [{ kind: 'power_plant', position: opening.locations.power_plant }]);
  assert.deepEqual(sent[2].action, { type: 'build', kind: 'barracks' });
});

test('manual yard control and uncertain opening orders prevent repeated placement', async () => {
  let now = 0;
  const sent: Intent[] = [];
  const runtime = createAgent(
    async intent => {
      sent.push(intent);
      return { kind: 'unknown' };
    },
    () => {},
    () => now,
  );
  const emit = (sequence: number) =>
    runtime.receive(ready(constructionWorld(sequence, [{ kind: 'power_plant', ready: true }])));
  emit(1);
  runtime.setOpening(opening, 'one');
  runtime.takeOverProduction('one', opening.yardId);
  runtime.setMode('control', 'one');
  assert.equal(runtime.status.opening.state, 'manual');
  assert.equal(sent.length, 0);

  runtime.setOpening(null, 'one');
  runtime.setOpening(opening, 'one');
  emit(2);
  assert.equal(sent.length, 1);
  await Promise.resolve();
  now = 3600;
  emit(3);
  emit(4);
  assert.equal(runtime.status.opening.state, 'unknown');
  assert.equal(sent.length, 1);
  runtime.receive(ready({ ...constructionWorld(1), matchId: 'two' }));
  assert.equal(runtime.status.opening.configured, false);
});

test('adapter translates native structure commands and submits placement only from a ready queue', async () => {
  const types = ['0x89B86E3D', '0x509BD329', '0x8ECE261C'] as const;
  const snapshot: Snapshot = {
    matchId: 'one',
    sequence: 2,
    capturedAt: new Date(500).toISOString(),
    freshness: 'fresh',
    player: { id: 1, credits: 3000 },
    unitCount: 0,
    units: [],
    buildings: [
      {
        instanceId: '42',
        typeId: '0x61A093F6',
        name: 'Yard',
        position: { x: 0, y: 0, z: 10 },
        health: null,
        production: [],
        trainable: types.map(typeId => ({ typeId, name: typeId, cost: 800, structure: true })),
      },
    ],
  };
  const feed: Feed = {
    connection: 'connected',
    sound: null,
    snapshotReason: null,
    snapshot,
    status: {
      source: 'native',
      gameBuild: 'Steam',
      buildSupport: 'supported',
      gamePhase: 'in_match',
      snapshotState: 'fresh',
      matchId: 'one',
    },
  };
  const orders: ProductionOrder[] = [];
  const client = {
    feed,
    async orderUnit() {
      throw new Error('wrong action');
    },
    async orderNativeUnit() {
      throw new Error('wrong action');
    },
    async orderProduction(order: ProductionOrder) {
      orders.push(order);
      return { ok: true, receipt: { sequence: snapshot.sequence + 1 } } as const;
    },
  };
  const intent = {
    matchId: 'one',
    sequence: 2,
    buildingId: '42',
    action: { type: 'build', kind: 'power_plant' },
  } as const;
  const place = {
    ...intent,
    action: { ...intent.action, type: 'place', position: opening.locations.power_plant },
  } as const;
  assert.deepEqual(await sendIntent(client, intent, 750, false), {
    kind: 'unavailable',
    reason: 'production_unavailable',
  });
  assert.deepEqual(await sendIntent(client, place, 750, true), { kind: 'busy', reason: 'queue_changed' });
  assert.deepEqual(await sendIntent(client, intent, 750, true), { kind: 'submitted', sequence: 3 });
  snapshot.buildings![0].production = [{ typeId: types[0], name: 'Power', progress: 100, state: 'ready_to_place' }];
  assert.deepEqual(await sendIntent(client, place, 750, true), { kind: 'submitted', sequence: 3 });
  assert.deepEqual(
    orders.map(order => order.action),
    [
      { type: 'build', typeId: types[0] },
      { type: 'place', typeId: types[0], position: opening.locations.power_plant },
    ],
  );
});

test('an alternate strategy reorders the opening and chooses squad work before the shared production lane', async () => {
  const created: string[] = [];
  const sent: Intent[] = [];
  const alternate: StrategyProfile = {
    id: 'barracks-first',
    version: 2,
    create(matchId) {
      created.push(matchId);
      const baseline = alliedBaseline.create(matchId);
      return {
        ...baseline,
        opening: [openingSteps[1], openingSteps[0]],
        squad: {
          ...baseline.squad,
          decide(world, members, retreatUntil, blocked) {
            const decision = baseline.squad.decide(world, members, retreatUntil, blocked);
            return {
              ...decision,
              next: {
                matchId: world.matchId,
                sequence: world.sequence,
                unitId: 'second',
                action: { type: 'move', direction: 'right' },
                reason: 'rally',
              },
            };
          },
        },
        chooseAction(candidates) {
          if (candidates.squad) return 'squad';
          if (candidates.construction) return 'construction';
          if (candidates.reinforcement) return 'reinforcement';
        },
      };
    },
  };
  const runtime = configureAgent([alliedBaseline, alternate], alternate.id)(
    async intent => {
      sent.push(intent);
      return { kind: 'submitted' };
    },
    () => {},
  );
  const emit = (
    sequence: number,
    queue?: Parameters<typeof constructionWorld>[1],
    owned?: Parameters<typeof constructionWorld>[2],
    matchId = 'one',
    training?: readonly InfantryKind[],
  ) => {
    const base = constructionWorld(sequence, queue, owned);
    const yard = base.construction!.yards.get(opening.yardId)!;
    const costs = new Map(yard.costs);
    costs.delete('refinery');
    runtime.receive(
      ready({
        ...base,
        matchId,
        soldiers: world(sequence).soldiers,
        production: productionWorld(sequence, training).production,
        construction: { ...base.construction!, yards: new Map([[yard.id, { ...yard, costs }]]) },
      }),
    );
  };

  emit(1);
  assert.deepEqual(runtime.status.strategy, { id: 'barracks-first', version: 2 });
  assert.deepEqual(
    runtime.status.opening.steps.map(step => step.kind),
    ['barracks', 'power_plant'],
  );
  assert.equal(runtime.status.opening.canConfigure, true);
  const plan = parseOpeningPlan(opening, runtime.status.opening.steps);
  assert.ok(plan);
  assert.equal(plan.locations.refinery, undefined);
  runtime.setOpening(plan, 'one');
  runtime.setReinforcements(true, 'one');
  runtime.setMode('control', 'one');
  assert.ok('unitId' in sent[0] && sent[0].unitId === 'second');

  runtime.takeOver('one', 'second');
  runtime.receive({ matchId: 'one', world: null, reason: 'stale' });
  emit(0);
  runtime.receive({ ...ready(world(2)), matchId: 'two' });
  assert.equal(runtime.status.opening.state, 'paused');
  assert.equal(sent.length, 1);
  emit(2);
  assert.deepEqual(sent[1].action, { type: 'build', kind: 'barracks' });
  await Promise.resolve();
  emit(3, [{ kind: 'barracks', ready: false }]);
  assert.equal(runtime.status.opening.command?.state, 'observed');
  assert.equal(sent[2].action.type, 'train');
  emit(4, [{ kind: 'barracks', ready: true }]);
  assert.equal(sent.length, 3);
  await Promise.resolve();
  emit(5, [{ kind: 'barracks', ready: true }], [], 'one', ['javelin']);
  assert.equal(runtime.status.reinforcement.command?.state, 'observed');
  assert.deepEqual(sent[3].action, { type: 'place', kind: 'barracks', position: opening.locations.barracks });
  assert.equal(sent.filter(intent => 'unitId' in intent).length, 1);
  await Promise.resolve();
  emit(6, [], [{ kind: 'barracks', position: opening.locations.barracks }], 'one', ['javelin']);
  assert.deepEqual(sent[4].action, { type: 'build', kind: 'power_plant' });

  runtime.setMode('paused', null);
  runtime.setMode('observe', 'one');
  assert.deepEqual(created, ['one']);
  emit(1, [], [], 'two');
  assert.deepEqual(created, ['one', 'two']);
  assert.equal(runtime.status.mode, 'paused');
  assert.equal(runtime.status.opening.configured, false);
  assert.equal(runtime.status.reinforcement.enabled, false);
});

test('command journal paginates matching records and isolates late updates across matches', () => {
  const changes: CommandHistoryChange[] = [];
  const journal = new CommandJournal(
    change => changes.push(change),
    () => 100,
  );
  const draft = { matchId: 'one', target: 'Barracks', action: 'Train' };
  journal.setMatch('one');
  for (let index = 0; index < 104; index++) {
    journal.add({ ...draft, source: index % 2 ? 'manual' : 'agent' }, { state: 'submitted' });
  }
  const queued = journal.add({ ...draft, source: 'manual' }, { state: 'queued' });
  const first = journal.read({ source: 'manual', state: 'submitted' });
  assert.equal(first.entries.length, 50);
  assert.equal(first.entries[0].id, 104);
  assert.equal(first.nextBeforeId, 6);
  const second = journal.read({ matchId: 'one', beforeId: 6, source: 'manual', state: 'submitted' });
  assert.deepEqual(
    second.entries.map(entry => entry.id),
    [4, 2],
  );
  assert.equal(second.nextBeforeId, null);

  journal.setMatch(null);
  const ended = journal.read();
  assert.equal(ended.matchId, 'one');
  assert.equal(ended.active, false);
  assert.deepEqual(
    ended.entries.slice(0, 3).map(entry => [entry.id, entry.state]),
    [
      [105, 'not_sent'],
      [104, 'submitted'],
      [103, 'unknown'],
    ],
  );
  journal.update(queued, { state: 'submitted' });
  assert.equal(journal.read().revision, ended.revision);

  journal.setMatch('two');
  const current = journal.add({ ...draft, matchId: 'two', source: 'manual' }, { state: 'queued' });
  journal.update(queued, { state: 'submitted' });
  assert.equal(journal.add({ ...draft, source: 'agent' }, { state: 'sending' }), undefined);
  assert.deepEqual(
    journal.read().entries.map(entry => [entry.id, entry.matchId, entry.state]),
    [[current, 'two', 'queued']],
  );
  assert.deepEqual(journal.read({ matchId: 'one' }).entries, []);
  assert.deepEqual(
    changes.map(change => change.revision),
    changes.map((_, index) => index + 1),
  );
});

test('manual command history distinguishes a receipt, a blocked order and an ambiguous result', () => {
  assert.deepEqual(manualCommandResult({ ok: true }, true), { state: 'submitted' });
  assert.deepEqual(manualCommandResult({ ok: false, reason: 'input_busy' }, false), {
    state: 'not_sent',
    reason: 'input_busy',
  });
  assert.deepEqual(manualCommandResult({ ok: false, reason: 'snapshot_unavailable' }, true), {
    state: 'not_sent',
    reason: 'snapshot_unavailable',
  });
  assert.deepEqual(manualCommandResult({ ok: false, reason: 'command_rejected' }, true), {
    state: 'rejected',
    reason: 'command_rejected',
  });
  for (const reason of ['command_unconfirmed', 'request_failed']) {
    assert.deepEqual(manualCommandResult({ ok: false, reason }, true), { state: 'unknown', reason });
  }
});

const sampleScriptInput: ProductionInputV1 = {
  credits: 1300,
  complete: true,
  owned: { peacekeeper: 3, javelin: 3 },
  queued: { peacekeeper: 0, javelin: 0 },
  remainingQueueCost: 0,
};
const sampleGoal: ReinforcementGoalV1 = { targets: { peacekeeper: 3, javelin: 5 }, reserveCredits: 500 };

test('script validation checks syntax, types, built-in samples and user expectations', () => {
  const draft = {
    name: '补员',
    source: defaultScriptSource,
    tests: JSON.stringify([{ name: 'more javelin', input: sampleScriptInput, expected: sampleGoal }]),
  };
  const { program, validation } = validateDraft(draft);
  assert.equal(validation.ok, true, JSON.stringify(validation));
  assert.equal(validation.tests.length, 6);
  assert.ok(program);
  assert.deepEqual(evaluate(program, sampleScriptInput), sampleGoal);
  assert.equal(evaluate(program, { ...sampleScriptInput, credits: null }), null);
  assert.equal(evaluate(program, { ...sampleScriptInput, credits: 1100 })?.targets.javelin, 3);

  const badExpectation = validateDraft({
    ...draft,
    tests: JSON.stringify([{ name: 'wrong answer', input: sampleScriptInput, expected: null }]),
  }).validation;
  assert.equal(badExpectation.ok, false);
  assert.deepEqual(badExpectation.tests.at(-1)?.actual, sampleGoal);

  const unknownField = validateDraft({
    ...draft,
    source: draft.source.replace('input.credits >=', 'input.unknown >='),
  });
  assert.equal(unknownField.validation.ok, false);
  assert.equal(unknownField.validation.diagnostics[0]?.line, 7);
  const excessiveGoal = validateDraft({ ...draft, source: draft.source.replace('peacekeeper: 3', 'peacekeeper: 1e9') });
  assert.equal(excessiveGoal.validation.ok, false);
  assert.match(excessiveGoal.validation.tests.find(test => !test.passed)?.error ?? '', /整数/);
  for (const unsupported of [
    draft.source.replace('if (input.credits', 'fetch("https://example.test");\n  if (input.credits'),
    draft.source.replace('if (input.credits', 'while (true) {}\n  if (input.credits'),
    draft.source.replace('if (input.credits', 'const bad = input.constructor;\n  if (input.credits'),
    draft.source.replace('if (input.credits', 'const bad = input["credits"];\n  if (input.credits'),
  ]) {
    const result = validateDraft({ ...draft, source: unsupported });
    assert.equal(result.program, undefined);
    assert.ok(result.validation.diagnostics.some(issue => issue.line === 2));
  }
});

function scriptVersion(id: string, run: PreparedScript['evaluate']): PreparedScript {
  return { ref: { id, name: id, revision: 1 }, evaluate: run, preview: run };
}

function scriptFrame(sequence: number, queue: readonly InfantryKind[] = [], matchId = 'one') {
  return { ...ready({ ...productionWorld(sequence, queue), matchId }), canControl: false };
}

test('observation managers share confirmed data before strategy execution and reset on a new match', () => {
  const position = { x: 0, y: 0, z: 0 };
  const nearby = { x: 100, y: 0, z: 0 };
  const power = { generated: 100, consumed: 125 };
  const building = { typeId: 'AlliedConstructionYard', name: 'Yard', position, health: null, production: null };
  const tank = {
    observationId: 'tank',
    typeId: 'Tank',
    name: 'Tank',
    position: nearby,
    health: { current: 90, max: 100 },
  };
  const report: unknown[] = [];
  const profile: StrategyProfile = {
    id: 'observe-managers',
    version: 1,
    create: () => ({
      managers: [
        {
          id: 'probe',
          onFrame({ frame, observations }) {
            report.push({
              friendly: observations.units.query({
                ownership: 'local',
                typeId: 'Peacekeeper',
                near: { position, radius: 10 },
              }).length,
              enemy: observations.units.query({ ownership: 'enemy' }).length,
              memory: observations.intel.lastSeen(2, 'tank')?.enemy.position.x,
              hidden: observations.intel.lastSeen(2, 'hidden'),
              hostileStructures: observations.map.structures('enemy').length,
              threats: observations.bases.threats().map(base => base.enemies.length),
              powerMargin: observations.economy.powerMargin(),
              credits: observations.economy.production(frame.world).credits,
              activeProtocols: observations.abilities.activeProtocols()?.map(protocol => protocol.id),
              cooldown: observations.abilities.protocol(8)?.cooldownSeconds,
            });
          },
        },
      ],
    }),
  };
  const runtime = configureAgent([profile], profile.id)(
    () => {
      throw new Error('observation should not submit');
    },
    () => {},
  );
  const emit = (sequence: number, at: number, first: boolean, matchId = 'one') => {
    const snapshot: Snapshot = {
      matchId,
      sequence,
      capturedAt: new Date(at).toISOString(),
      freshness: 'fresh',
      player: {
        id: 1,
        credits: 1500,
        power,
        protocols: first
          ? [
              { id: 7, name: 'Ready', state: 'active' },
              { id: 8, name: 'Waiting', state: 'cooling_down', cooldownSeconds: 6 },
            ]
          : undefined,
      },
      unitCount: 1,
      units: [{ observationId: 'own', typeId: 'Peacekeeper', name: 'Infantry', position }],
      buildings: [building],
      enemies: [
        {
          playerId: 2,
          unitCount: 2,
          units: [
            { ...tank, localVisibility: first ? 'visible' : 'hidden', position: first ? nearby : position },
            { ...tank, observationId: 'hidden', localVisibility: 'unknown' },
          ],
          buildings: [{ ...building, localVisibility: 'hidden' }],
        },
      ],
    };
    runtime.receive(readFrame(rosterFeed(snapshot), at, false));
  };
  emit(1, 1000, true);
  runtime.setMode('observe', 'one');
  const initial = {
    friendly: 1,
    enemy: 1,
    memory: 100,
    hidden: undefined,
    hostileStructures: 0,
    threats: [1],
    powerMargin: -25,
    credits: 1500,
    activeProtocols: [7],
    cooldown: 6,
  };
  assert.deepEqual(report[0], initial);
  runtime.setMode('paused', 'one');
  emit(2, 2000, false);
  runtime.setMode('observe', 'one');
  const hidden = { ...initial, enemy: 0, threats: [0], activeProtocols: undefined, cooldown: undefined };
  assert.deepEqual(report[1], hidden);
  emit(3, 16_000, false);
  const expired = { ...hidden, memory: undefined };
  assert.deepEqual(report[2], expired);
  emit(4, 16_500, true);
  runtime.receive({ matchId: null, world: null, reason: 'not_in_match' });
  emit(1, 17_000, false, 'two');
  runtime.setMode('observe', 'two');
  assert.deepEqual(report[4], expired);
});

test('the registered sentry strategy runs without a defense squad or production manager', async () => {
  const sent: Intent[] = [];
  const runtime = configureAgent(agentProfiles, 'allied-sentry')(
    async intent => {
      sent.push(intent);
      return { kind: 'rejected' };
    },
    () => {},
  );
  const emit = (sequence: number, matchId = 'one') => {
    const sample = world(sequence, 25, matchId);
    const soldiers = new Map(sample.soldiers);
    soldiers.set('second', { ...soldiers.get('second')!, stance: 'guard' });
    runtime.receive(ready({ ...sample, soldiers }));
  };
  emit(1);
  runtime.setMode('observe', 'one');
  assert.equal(runtime.status.strategy?.id, 'allied-sentry');
  assert.equal(runtime.status.reason, 'running');
  assert.equal(runtime.status.squadSize, 0);
  assert.equal(runtime.status.reinforcement.canEnable, false);
  assert.equal(sent.length, 0);
  runtime.setMode('control', 'one');
  emit(2);
  assert.equal(describeAgent(sent[0], null).details?.[0], '步兵原地警戒');
  await Promise.resolve();
  emit(3);
  assert.equal(sent.length, 1);
  emit(1, 'two');
  runtime.setMode('control', 'two');
  assert.equal(sent.length, 2);
});

test('scouting detours around blocked tiles and returns on the same navigation grid', async () => {
  const profile: StrategyProfile = {
    id: 'grid-scout',
    version: 1,
    create: () => ({
      managers: ['scout'],
      scout: { ...scoutPolicy, waypoints: () => [{ x: 250, y: 150 }] },
    }),
  };
  const moves: string[] = [];
  const agent = configureAgent([profile], profile.id)(
    async intent => {
      assert.equal(intent.action.type, 'move');
      assert.ok(intent.action.direction);
      moves.push(intent.action.direction);
      return { kind: 'submitted' };
    },
    () => {},
  );
  const emit = (sequence: number, x: number, y: number, rows = ['...', '.#.', '...']) => {
    agent.receive(
      ready({
        ...world(sequence),
        navigationGrid: { originX: 0, originY: 0, rows },
        dedicatedScouts: new Map([['dog', { id: 'dog', position: { x, y } }]]),
      }),
    );
  };
  const positions = [
    [50, 150],
    [50, 250],
    [150, 250],
    [250, 250],
    [250, 150],
    [250, 250],
    [150, 250],
    [50, 250],
    [50, 150],
  ];
  for (const [index, [x, y]] of positions.entries()) {
    emit(index + 1, x, y);
    if (index === 0) {
      agent.setScouting(true, 'one');
      agent.setMode('control', 'one');
    }
    await Promise.resolve();
  }
  assert.deepEqual(moves, ['up', 'right', 'right', 'down', 'up', 'left', 'left', 'down']);
  assert.equal(agent.status.scouting.state, 'completed');
  agent.setScouting(true, 'one');
  emit(10, 50, 150, ['###', '.#.', '###']);
  assert.equal(agent.status.scouting.state, 'blocked');
  assert.equal(moves.length, 8);
});

test('target preview uses visible identified units and clears on stale observations', () => {
  const agent = createAgent(
    () => {
      throw new Error('observation cannot send commands');
    },
    () => {},
  );
  const base = world(1);
  const enemy = { playerId: 2, typeId: 'tank' };
  agent.receive(
    ready({
      ...base,
      visibleEnemies: [
        { ...enemy, id: 'far', position: { x: 200, y: 0 } },
        { ...enemy, position: { x: 21, y: 0 } },
        { ...enemy, id: 'gone', position: { x: 25, y: 0 }, health: { current: 0, max: 100 } },
        { ...enemy, id: 'near', position: { x: 80, y: 0 } },
      ],
    }),
  );
  assert.equal(agent.setMode('observe', 'one').targetPreview?.id, 'near');
  agent.receive(ready(world(2)));
  assert.equal(agent.status.targetPreview?.id ?? null, null);
  agent.receive(ready({ ...base, sequence: 3, visibleEnemies: [{ ...enemy, id: 'near', position: { x: 80, y: 0 } }] }));
  assert.equal(agent.status.targetPreview?.id, 'near');
  agent.receive({ matchId: 'one', world: null, reason: 'stale' });
  assert.equal(agent.status.targetPreview, null);
});

test('opening checks observed site occupation again before issuing placement', async () => {
  const actions: Intent['action'][] = [];
  const agent = createAgent(
    async ({ action }) => {
      actions.push(action);
      return { kind: 'submitted' };
    },
    () => {},
  );
  agent.receive(ready(constructionWorld(1)));
  agent.setOpening(opening, 'one');
  agent.setMode('control', 'one');
  assert.equal(actions[0]?.type, 'build');
  await Promise.resolve();
  const sites = constructionWorld(2, [{ kind: 'power_plant', ready: true }]);
  agent.receive(
    ready({
      ...sites,
      buildings: [
        {
          ownership: 'neutral',
          typeId: 'tech',
          position: opening.locations.power_plant,
          constructionYard: false,
        },
      ],
    }),
  );
  assert.equal(agent.status.opening.state, 'unavailable');
  assert.equal(actions.length, 1);
  agent.receive(ready(constructionWorld(3, [{ kind: 'power_plant', ready: true }])));
  assert.equal(actions.length, 1);
});

test('two threatened bases form distinct squads and release units when one threat clears', async () => {
  const sent: Intent[] = [];
  const runtime = createAgent(
    async intent => {
      sent.push(intent);
      return { kind: 'submitted' };
    },
    () => {},
  );
  const west = { x: 0, y: 0 };
  const east = { x: 400, y: 0 };
  const emit = (sequence: number, eastThreat: boolean, eastStance: Soldier['stance'] = 'guard') => {
    runtime.receive(
      ready({
        ...world(sequence),
        buildings: [
          { id: 'west', ownership: 'local', typeId: 'yard', position: west, constructionYard: true },
          { id: 'east', ownership: 'local', typeId: 'yard', position: east, constructionYard: true },
        ],
        soldiers: new Map([
          ['west-unit', { id: 'west-unit', name: '西侧步兵', position: west, stance: 'guard' }],
          ['east-unit', { id: 'east-unit', name: '东侧步兵', position: east, stance: eastStance }],
        ]),
        visibleEnemies: (eastThreat ? [-250, 650, 690] : [-250]).map(x => ({ position: { x, y: 0 } })),
      }),
    );
  };
  emit(1, true);
  assert.equal(runtime.setMode('control', 'one').squadSize, 2);
  assert.deepEqual(runtime.squadMembership?.squads, [
    { id: 'yard:east', memberIds: ['east-unit'] },
    { id: 'yard:west', memberIds: ['west-unit'] },
  ]);
  assert.ok('unitId' in sent[0] && sent[0].unitId === 'east-unit');
  await Promise.resolve();
  emit(2, true, 'hold_ground');
  assert.ok('unitId' in sent[1] && sent[1].unitId === 'west-unit');
  await Promise.resolve();
  runtime.setScouting(true, 'one');
  emit(3, false, 'hold_ground');
  assert.deepEqual(runtime.squadMembership?.squads, [{ id: 'yard:west', memberIds: ['west-unit'] }]);
  assert.equal(runtime.status.scouting.unitName, '东侧步兵');

  const roster = new MatchRoster(() => {});
  roster.receive(rosterFeed(rosterSnapshot(3, [rosterUnit('east-unit'), rosterUnit('west-unit')])), true, false);
  const before = [
    { id: 'yard:east', memberIds: ['east-unit'] },
    { id: 'yard:west', memberIds: ['west-unit'] },
  ];
  roster.syncSquads('one', before);
  const eastName = roster.view.squads[0].name;
  roster.syncSquads('one', runtime.squadMembership!.squads);
  assert.deepEqual(
    roster.view.squads.map(squad => squad.id),
    ['yard:west'],
  );
  assert.deepEqual(roster.resolve('one', eastName, 3), { ok: false, reason: 'no_available_members' });
  roster.syncSquads('one', before);
  assert.equal(roster.view.squads.find(squad => squad.id === 'yard:east')?.name, eastName);
});

test('build order changes at an idle yard and construction receipts are isolated by yard', async () => {
  const sent: Intent[] = [];
  const reports: { first?: string; second?: string; yards: number }[] = [];
  const custom: StrategyProfile = {
    id: 'reactive-opening',
    version: 1,
    create(matchId) {
      return {
        ...alliedBaseline.create(matchId),
        managers: [
          'construction',
          {
            id: 'yard-observer',
            onFrame({ observations }) {
              reports.push({
                first: observations.buildings.lastCommand('42')?.state,
                second: observations.buildings.lastCommand('43')?.state,
                yards: observations.buildings.yards().length,
              });
            },
          },
        ],
        openingPriority: world => (world.visibleEnemies.length ? 'barracks' : 'power_plant'),
      };
    },
  };
  const runtime = configureAgent([custom], custom.id)(
    async intent => {
      sent.push(intent);
      return 'buildingId' in intent && intent.buildingId === '43' ? { kind: 'rejected' } : { kind: 'submitted' };
    },
    () => {},
  );
  const barracks = [{ kind: 'barracks', position: opening.locations.barracks }] as const;
  const emit = (
    sequence: number,
    options: { threatened?: boolean; queued?: boolean; placed?: boolean; secondIdle?: boolean } = {},
  ) => {
    const world = constructionWorld(
      sequence,
      options.queued ? [{ kind: 'barracks', ready: true }] : [],
      options.placed ? barracks : [],
    );
    const construction = world.construction!;
    const second = {
      ...construction.yards.get('42')!,
      id: '43',
      queue: options.secondIdle ? [] : ([{ kind: 'refinery', ready: true }] as const),
    };
    runtime.receive(
      ready({
        ...world,
        visibleEnemies: options.threatened ? [{ position: { x: 75, y: 0 } }] : [],
        construction: { ...construction, yards: new Map(construction.yards).set(second.id, second) },
      }),
    );
  };
  emit(1);
  runtime.setOpening(opening, 'one');
  assert.equal(runtime.setMode('observe', 'one').opening.kind, 'power_plant');
  runtime.setMode('control', 'one');
  emit(2, { threatened: true });
  assert.deepEqual(sent[0].action, { type: 'build', kind: 'barracks' });
  await Promise.resolve();
  emit(3, { queued: true });
  assert.deepEqual(sent[1].action, { type: 'place', kind: 'barracks', position: opening.locations.barracks });
  await Promise.resolve();
  runtime.setMode('paused', 'one');
  emit(4, { placed: true });
  runtime.setOpening(null, 'one');
  runtime.setOpening({ ...opening, yardId: '43' }, 'one');
  emit(5, { placed: true, secondIdle: true });
  runtime.setMode('control', 'one');
  assert.ok('buildingId' in sent[2] && sent[2].buildingId === '43');
  await Promise.resolve();
  emit(6, { placed: true, secondIdle: true });
  assert.deepEqual(reports.at(-1), { first: 'confirmed', second: 'rejected', yards: 2 });
});

test('opponent reports separate brief contact, sustained pressure and confirmed expansion', () => {
  const agent = createAgent(
    () => undefined,
    () => {},
  );
  const yard = (x: number, localVisibility?: 'visible' | 'hidden') => ({
    typeId: 'AlliedConstructionYard',
    name: 'Yard',
    position: { x, y: 0, z: 0 },
    health: null,
    production: null,
    localVisibility,
  });
  const emit = (
    sequence: number,
    at: number,
    count: number,
    enemyYards: Snapshot['buildings'] = [],
    matchId = 'one',
  ) => {
    const units = Array.from({ length: count }, (_, i) => ({
      ...rosterUnit('enemy-' + i, { position: { x: 100 + i, y: 0, z: 0 } }),
      localVisibility: 'visible' as const,
    }));
    const snapshot = rosterSnapshot(sequence, [], {
      matchId,
      capturedAt: new Date(at).toISOString(),
      buildings: [yard(0)],
      enemies: [{ playerId: 2, unitCount: units.length, units, buildings: enemyYards }],
    });
    agent.receive(readFrame(rosterFeed(snapshot), at, false));
  };
  const report = () => agent.status.opponents[0];
  emit(1, 0, 1, [yard(1000, 'visible'), yard(2000, 'hidden')]);
  assert.equal(report()?.pressure, 'contact');
  assert.equal(report()?.expansion, undefined);
  emit(2, 500, 2, [yard(1000, 'visible'), yard(1000, 'visible')]);
  assert.equal(report()?.expansion, undefined);
  emit(3, 1250, 2);
  emit(4, 1250, 2);
  assert.equal(report()?.pressure, 'contact');
  emit(5, 2000, 2);
  assert.equal(report()?.pressure, 'sustained');
  emit(6, 4600, 2);
  assert.equal(report()?.pressure, 'contact');
  emit(7, 4700, 0, [yard(1000, 'visible'), yard(2000, 'visible')]);
  assert.deepEqual(report(), {
    playerId: 2,
    pressure: 'none',
    nearbyUnits: 0,
    expansion: { confirmedAt: 4700, visibleYards: 2 },
  });
  agent.receive({ matchId: 'one', world: null, reason: 'stale' });
  assert.deepEqual(agent.status.opponents, []);
  emit(8, 7300, 0, [yard(1000, 'visible')]);
  assert.deepEqual(report()?.expansion, { confirmedAt: 4700, visibleYards: 2 });
  emit(1, 7400, 0, [yard(1000, 'visible')], 'two');
  assert.equal(report()?.expansion, undefined);
});

test('baseline prioritizes an available barracks during sustained pressure and finishes queued work', () => {
  const agent = createAgent(
    () => undefined,
    () => {},
  );
  const emit = (
    sequence: number,
    at: number,
    options: { pressure?: boolean; locked?: boolean; queued?: boolean; placed?: boolean; expanded?: boolean } = {},
  ) => {
    const world = constructionWorld(
      sequence,
      options.queued ? [{ kind: 'barracks', ready: true }] : [],
      options.placed ? [{ kind: 'barracks', position: opening.locations.barracks }] : [],
    );
    const construction = world.construction!;
    const yard = construction.yards.get(opening.yardId)!;
    agent.receive(
      ready({
        ...world,
        capturedAt: at,
        construction: {
          ...construction,
          yards: new Map([
            [yard.id, { ...yard, disabled: new Set<ConstructionKind>(options.locked ? ['barracks'] : []) }],
          ]),
        },
        buildings: [
          { id: yard.id, ownership: 'local', typeId: 'yard', position: yard.position, constructionYard: true },
          ...(options.expanded
            ? [1000, 2000].map(x => ({
                ownership: 'enemy' as const,
                playerId: 2,
                typeId: 'yard',
                position: { x, y: 0 },
                constructionYard: true,
              }))
            : []),
        ],
        visibleEnemies: options.pressure ? [130, 140].map(x => ({ playerId: 2, position: { x, y: 100 } })) : [],
      }),
    );
  };
  const kind = () => agent.status.opening.kind;
  emit(1, 0, { pressure: true });
  agent.setOpening(opening, 'one');
  agent.setMode('observe', 'one');
  assert.equal(kind(), 'power_plant');
  emit(2, 750, { pressure: true, expanded: true });
  assert.equal(kind(), 'power_plant');
  assert.equal(agent.status.opponents[0].expansion?.visibleYards, 2);
  emit(3, 1500, { pressure: true, locked: true });
  assert.equal(kind(), 'power_plant');
  emit(4, 1600, { pressure: true });
  assert.equal(kind(), 'barracks');
  emit(5, 1700, { queued: true });
  assert.equal(kind(), 'barracks');
  assert.equal(agent.status.opening.state, 'ready_to_place');
  emit(6, 1800, { placed: true });
  assert.equal(kind(), 'power_plant');
});

test('sustained pressure permits enabled reinforcement while saving for a refinery', () => {
  const sent: Intent[] = [];
  const agent = createAgent(
    intent => {
      sent.push(intent);
      return undefined;
    },
    () => {},
  );
  const owned = openingSteps.slice(0, 2).map(({ kind }) => ({ kind, position: opening.locations[kind] }));
  const emit = (sequence: number, at: number) => {
    agent.receive(
      ready({
        ...constructionWorld(sequence, [], owned),
        capturedAt: at,
        buildings: [
          { id: opening.yardId, ownership: 'local', typeId: 'yard', position: { x: 0, y: 0 }, constructionYard: true },
        ],
        visibleEnemies: [50, 60].map(x => ({ playerId: 2, position: { x, y: 0 } })),
      }),
    );
  };
  emit(1, 0);
  agent.setOpening(opening, 'one');
  agent.setReinforcements(true, 'one');
  agent.setMode('control', 'one');
  assert.equal(agent.status.reinforcement.state, 'waiting_for_opening');
  emit(2, 750);
  assert.equal(sent.length, 0);
  emit(3, 1500);
  assert.equal(agent.status.opening.state, 'waiting_for_funds');
  assert.equal(agent.status.reinforcement.state, 'ready');
  assert.equal(sent[0]?.action.type, 'train');
});

test('attack preview uses unassigned infantry and yields to sustained base pressure', () => {
  const agent = createAgent(
    () => {
      throw new Error('attack preview cannot submit');
    },
    () => {},
  );
  const emit = (sequence: number, at: number, pressure = false) => {
    const sample = world(sequence);
    const soldiers = new Map(sample.soldiers);
    soldiers.set('third', { id: 'third', position: { x: 40, y: 0 }, stance: 'hold_ground' });
    soldiers.set('reserve-a', { id: 'reserve-a', position: { x: 500, y: 0 }, stance: 'hold_ground' });
    soldiers.set('reserve-b', { id: 'reserve-b', position: { x: 520, y: 0 }, stance: 'hold_ground' });
    const target = { id: 'target', playerId: 2, position: { x: 900, y: 0 } };
    agent.receive(
      ready({
        ...sample,
        capturedAt: at,
        soldiers,
        buildings: [
          { id: 'home', ownership: 'local', typeId: 'yard', position: { x: 0, y: 0 }, constructionYard: true },
        ],
        visibleEnemies: pressure ? [50, 60].map(x => ({ playerId: 2, position: { x, y: 0 } })) : [target],
      }),
    );
  };
  emit(1, 0);
  const plan = agent.setMode('observe', 'one').attackPlan;
  assert.ok(plan && plan.state === 'advance');
  assert.deepEqual(plan.memberIds, ['reserve-b', 'reserve-a']);
  assert.equal(plan.target.id, 'target');
  assert.deepEqual(plan.firstStep, { state: 'move', direction: 'right' });
  agent.takeOver('one', 'reserve-a');
  assert.equal(agent.status.attackPlan, null);
  emit(2, 500, true);
  assert.deepEqual(agent.status.attackPlan, { state: 'waiting_for_units' });
  emit(3, 1250, true);
  emit(4, 2000, true);
  assert.deepEqual(agent.status.attackPlan, { state: 'needed_for_defense' });
  agent.receive({ matchId: 'one', world: null, reason: 'stale' });
  assert.equal(agent.status.attackPlan, null);
});

test('ordered modules share observations, reserve in-flight units and end once per match', async () => {
  const events: string[] = [];
  let reply!: (result: Submission) => void;
  const profile: StrategyProfile = {
    id: 'claims',
    version: 1,
    create() {
      let sequence = 0;
      const manager: AgentManager = {
        id: 'observations',
        onStart: id => events.push('start ' + id),
        onFrame: ({ frame }) => {
          sequence = frame.world.sequence;
        },
        onEnd: () => events.push('end'),
      };
      const first: AgentManager = {
        id: 'first',
        onFrame({ units }) {
          if (sequence === 1) units.claim('lead');
          else units.release('lead');
        },
        candidate: frame => ({
          matchId: frame.matchId,
          sequence,
          unitId: 'lead',
          reason: 'task',
          label: 'A',
          action: { type: 'move', direction: 'right' },
        }),
      };
      const second: AgentManager = {
        id: 'second',
        onFrame({ units }) {
          events.push(sequence + ' ' + units.claim('lead'));
        },
        candidate: frame => ({
          matchId: frame.matchId,
          sequence,
          unitId: 'lead',
          reason: 'task',
          label: 'B',
          action: { type: 'move', direction: 'right' },
        }),
      };
      return { managers: [manager, first, second] };
    },
  };
  const sent: Intent[] = [];
  const runtime = configureAgent([profile], profile.id)(
    intent => {
      sent.push(intent);
      return new Promise(resolve => {
        reply = resolve;
      });
    },
    () => {},
  );
  runtime.receive(ready(world(1)));
  runtime.setMode('control', 'one');
  runtime.receive(ready(world(2)));
  runtime.receive(ready(world(2)));
  assert.deepEqual(events, ['start one', '1 false', '2 false']);
  assert.equal(sent.length, 1);
  reply({ kind: 'rejected' });
  await Promise.resolve();
  runtime.receive(ready(world(3)));
  assert.deepEqual(
    sent.map(intent => 'label' in intent && intent.label),
    ['A', 'B'],
  );
  assert.equal(events.at(-1), '3 true');
  runtime.takeOver('one', 'lead');
  runtime.receive(ready(world(4)));
  assert.equal(events.at(-1), '4 false');
  runtime.receive({ matchId: 'one', world: null, reason: 'stale' });
  runtime.receive({ matchId: null, world: null, reason: 'not_in_match' });
  runtime.receive(ready(world(1, 25, 'two')));
  assert.deepEqual(events.slice(-2), ['end', 'start two']);
  reply({ kind: 'unavailable' });
  await Promise.resolve();
  assert.equal(runtime.status.mode, 'paused');
});

for (const urgent of ['retreat', 'scout_return', null] as const) {
  test('pending production preserves action order for ' + (urgent ?? 'ordinary rally'), async () => {
    const sent: Intent[] = [];
    let finish!: (goal: ReinforcementGoalV1) => void;
    const script = scriptVersion(
      'delayed',
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const runtime = createAgent(
      async intent => {
        sent.push(intent);
        return { kind: 'submitted' };
      },
      () => {},
      () => 0,
      undefined,
      () => script,
    );
    const emit = (sequence: number) => {
      const retreat = sequence > 1 && urgent === 'retreat';
      const dogX = sequence > 1 ? 1100 : 1000;
      const contacts = urgent === 'scout_return' ? [dogX] : retreat ? [120, 130, 140] : [];
      runtime.receive(
        ready({
          ...productionWorld(sequence),
          soldiers: world(sequence, retreat ? 125 : 25).soldiers,
          dedicatedScouts: new Map([['dog', { id: 'dog', position: { x: dogX, y: 0 } }]]),
          visibleEnemies:
            sequence > 1 ? contacts.map(x => ({ position: { x, y: 0 }, health: { current: 100, max: 100 } })) : [],
        }),
      );
    };
    emit(1);
    if (urgent === 'scout_return') runtime.setScouting(true, 'one');
    runtime.setMode('observe', 'one');
    runtime.setReinforcements(true, 'one');
    runtime.setMode('control', 'one');
    emit(2);
    assert.equal(runtime.status.reinforcement.state, 'script_evaluating');
    if (urgent) assert.equal('reason' in sent[0] && sent[0].reason, urgent);
    else assert.equal(sent.length, 0);
    finish(sampleGoal);
    await Promise.resolve();
    emit(2);
    assert.equal(sent.length, 1);
    if (!urgent) assert.equal(sent[0].action.type, 'train');
  });
}

test('hot switch waits for the old training receipt and tags only the new version on the next training intent', async () => {
  const sent: Intent[] = [];
  let reply!: (outcome: Submission) => void;
  const old = new Promise<Submission>(resolve => {
    reply = resolve;
  });
  const runtime = createAgent(
    intent => {
      sent.push(intent);
      return sent.length === 1 ? old : Promise.resolve({ kind: 'submitted' });
    },
    () => {},
    () => 0,
  );

  runtime.receive(scriptFrame(1));
  runtime.setReinforcements(true, 'one');
  runtime.setMode('control', 'one');
  assert.equal(sent[0]?.action.type, 'train');
  const script = scriptVersion('larger-reserve', async () => ({
    ...sampleGoal,
    targets: { peacekeeper: 5, javelin: 2 },
  }));
  assert.deepEqual(
    runtime.setReinforcementScript(
      { action: 'activate', matchId: 'one', revision: 0, versionId: script.ref.id },
      script,
    ),
    { ok: true },
  );
  const beforeSwitch = runtime.status.reinforcementScript?.active;
  assert.equal(beforeSwitch, null);
  runtime.receive(scriptFrame(2));
  assert.equal(sent.length, 1);
  reply({ kind: 'submitted', sequence: 3 });
  await old;
  runtime.receive(scriptFrame(3, ['javelin']));
  await Promise.resolve();
  assert.equal(runtime.status.reinforcementScript?.active?.id, script.ref.id);
  assert.equal(sent.length, 1);
  assert.equal(runtime.status.reinforcement.state, 'waiting_for_queue');
  runtime.receive(scriptFrame(4));
  await Promise.resolve();
  assert.deepEqual(sent[1], {
    matchId: 'one',
    sequence: 4,
    buildingId: 'east',
    action: { type: 'train', kind: 'peacekeeper' },
    script: script.ref,
  });
});

test('script preview is read-only and late script results cannot survive new frames or a match change', async () => {
  const sent: Intent[] = [];
  const evaluations: ((goal: ReinforcementGoalV1 | null) => void)[] = [];
  const script = scriptVersion(
    'sandbox',
    () =>
      new Promise(resolve => {
        evaluations.push(resolve);
      }),
  );
  const prepared = { ...script, preview: async () => sampleGoal };
  const runtime = createAgent(
    async intent => {
      sent.push(intent);
      return { kind: 'submitted' };
    },
    () => {},
  );
  runtime.receive(scriptFrame(1));
  const preview = await runtime.previewReinforcement('one', async () => sampleGoal);
  assert.equal(preview.ok, true);
  assert.equal(sent.length, 0);
  runtime.setReinforcementScript(
    { action: 'activate', matchId: 'one', revision: 0, versionId: script.ref.id },
    prepared,
  );
  runtime.receive(scriptFrame(2));
  runtime.setReinforcements(true, 'one');
  runtime.setMode('control', 'one');
  runtime.receive(scriptFrame(3));
  evaluations[0](sampleGoal);
  await Promise.resolve();
  assert.equal(sent.length, 0);
  runtime.receive({ matchId: 'one', world: null, reason: 'stale' });
  evaluations[1](sampleGoal);
  await Promise.resolve();
  assert.equal(sent.length, 0);
  runtime.receive(scriptFrame(1, [], 'two'));
  assert.equal(runtime.status.reinforcementScript?.active, null);
  assert.equal(runtime.status.mode, 'paused');
});

test('script failures roll back only the module, while uncertain orders keep the existing production suspension', async () => {
  const good = scriptVersion('previous-good', async () => null);
  const broken = scriptVersion('runtime-timeout', async () => {
    throw new Error('脚本评估超时');
  });
  const sent: Intent[] = [];
  let now = 0;
  const runtime = createAgent(
    async intent => {
      sent.push(intent);
      return { kind: 'unknown', reason: 'command_unconfirmed' };
    },
    () => {},
    () => now,
    undefined,
    () => good,
  );
  runtime.receive(scriptFrame(1));
  runtime.setReinforcements(true, 'one');
  runtime.setMode('control', 'one');
  await Promise.resolve();
  assert.equal(runtime.status.reinforcement.state, 'script_waiting');
  runtime.setReinforcementScript({ action: 'activate', matchId: 'one', revision: 0, versionId: broken.ref.id }, broken);
  runtime.receive(scriptFrame(2));
  await Promise.resolve();
  assert.equal(runtime.status.reinforcementScript?.active?.id, good.ref.id);
  assert.equal(runtime.status.reinforcementScript?.fault?.version.id, broken.ref.id);
  assert.equal(runtime.status.mode, 'control');
  assert.equal(sent.length, 0);

  runtime.setReinforcementScript({ action: 'builtin', matchId: 'one', revision: 3 }, null);
  runtime.receive(scriptFrame(3));
  await Promise.resolve();
  assert.equal(sent.length, 1);
  now = 5000;
  runtime.setReinforcementScript({ action: 'activate', matchId: 'one', revision: 5, versionId: good.ref.id }, good);
  runtime.receive(scriptFrame(4));
  await Promise.resolve();
  assert.equal(runtime.status.reinforcementScript?.active?.id, good.ref.id);
  assert.equal(runtime.status.reinforcement.state, 'unknown');
  assert.equal(sent.length, 1);
});

type RosterUnit = Snapshot['units'][number];

function rosterUnit(id: string, rest: Partial<RosterUnit> = {}): RosterUnit {
  return { observationId: id, typeId: 'Peacekeeper', name: '维和步兵', position: { x: 0, y: 0, z: 0 }, ...rest };
}

function rosterSnapshot(sequence: number, units: RosterUnit[], extra: Partial<Snapshot> = {}): Snapshot {
  return {
    matchId: 'one',
    sequence,
    capturedAt: new Date(0).toISOString(),
    freshness: 'fresh',
    player: { id: 1, credits: 3000, faction: 'allies' },
    unitCount: units.length,
    units,
    ...extra,
  };
}

function rosterFeed(snapshot: Snapshot, source: 'demo' | 'native' = 'demo'): Feed {
  return {
    connection: 'connected',
    sound: null,
    snapshotReason: null,
    snapshot,
    status: {
      source,
      gameBuild: 'test',
      buildSupport: 'supported',
      gamePhase: 'in_match',
      snapshotState: snapshot.freshness,
      matchId: snapshot.matchId,
    },
  };
}

test('each faction has 100 names with unique normalized names and aliases', () => {
  const known = new Set<string>();
  for (const [faction, entries] of Object.entries(unitNames)) {
    assert.equal(entries.length, 100, faction);
    for (const [name, alias] of entries) {
      for (const value of [name, alias]) {
        const normalized = normalizeCallsign(value);
        assert.ok(normalized, `Empty name or alias in ${faction}`);
        assert.ok(!known.has(normalized), `Duplicate callsign ${value} in ${faction}`);
        known.add(normalized);
      }
    }
  }
});

test('each faction uses 50 distinct squad callsigns before cycling through them with new sequence numbers', () => {
  const known = new Set<string>();
  for (const faction of ['allies', 'soviet', 'japan'] as const) {
    const names = squadNames[faction];
    assert.equal(names.length, 50, faction);
    const roster = new MatchRoster(() => {});
    roster.receive(
      rosterFeed(
        rosterSnapshot(1, [rosterUnit('member', { control: { instanceId: 'member', stance: 'guard' } })], {
          player: { id: 1, credits: 3000, faction },
        }),
      ),
      true,
      false,
    );
    for (const [index, name] of names.entries()) {
      const normalized = normalizeCallsign(name);
      assert.ok(normalized && !known.has(normalized), `Invalid or duplicate squad callsign ${name}`);
      known.add(normalized);
      roster.syncSquad('one', `squad-${index + 1}`, ['member']);
    }
    assert.deepEqual(
      roster.view.squads.map(squad => squad.name),
      names.map((name, index) => `${name}${spokenNumber(index + 1)}队`),
    );
    roster.syncSquad('one', 'squad-51', ['member']);
    const next = roster.resolve('one', `${names[0]}五十一队`, 1);
    assert.ok(next.ok && next.kind === 'squad');
    assert.equal(next.squad.id, 'squad-51');
    assert.equal(roster.view.squads[0].name, `${names[0]}一队`);
  }
});

test('roster uses faction names for visible units of each player and resolves only eligible local actors', () => {
  const jack = rosterUnit('jack-unit', { control: { instanceId: 'jack-unit', stance: 'guard' } });
  const miller = rosterUnit('miller-unit', {
    containment: 'garrisoned',
    control: { instanceId: 'miller-unit', stance: 'guard' },
  });
  const snapshot = rosterSnapshot(1, [jack, miller], {
    allies: [
      {
        player: { id: 2, faction: 'soviet', credits: null },
        unitCount: 1,
        units: [rosterUnit('ally', { name: '铁锤坦克' })],
      },
    ],
    enemies: [
      {
        playerId: 3,
        faction: 'japan',
        unitCount: 2,
        units: [
          rosterUnit('seen', { name: '海啸坦克', localVisibility: 'visible' }),
          rosterUnit('unknown', { name: '海啸坦克', localVisibility: 'unknown' }),
        ],
      },
    ],
  });
  const roster = new MatchRoster(() => {});
  roster.receive(rosterFeed(snapshot), true, false);
  assert.deepEqual(
    roster.view.units.map(({ name, availability }) => [name, availability]),
    [
      ['杰克', 'ready'],
      ['米勒', 'contained'],
      ['伊万', 'read_only'],
      ['健太', 'read_only'],
    ],
  );
  assert.deepEqual(roster.resolve('one', '米勒', 1), { ok: false, reason: 'unit_contained' });
  assert.deepEqual(roster.resolve('one', 'Ivan', 1), { ok: false, reason: 'not_controllable' });
  assert.deepEqual(roster.resolve('one', 'Kenta', 1), { ok: false, reason: 'not_controllable' });
  assert.deepEqual(roster.resolve('one', '杰可', 1), { ok: false, reason: 'unknown_name' });
  roster.syncSquad('one', 'defense', ['jack-unit', 'miller-unit']);
  const resolved = roster.resolve('one', '鹰眼 １ 队', 1);
  assert.ok(resolved.ok && resolved.kind === 'squad');
  assert.deepEqual(
    resolved.members.map(member => member.control),
    [{ instanceId: 'jack-unit' }],
  );
  assert.deepEqual(resolved.skipped, ['miller-unit']);
  assert.equal(resolved.squad.name, '鹰眼一队');

  const label = (match: string, id: string) => roster.labelForUnit(match, id);
  assert.equal(
    describeManual(
      { matchId: 'one', unitId: 'jack-unit', action: { type: 'move', direction: 'right' } },
      snapshot,
      label,
    ).target,
    '杰克 · 维和步兵',
  );
  assert.equal(
    describeAgent(
      { matchId: 'one', sequence: 1, unitId: 'jack-unit', reason: 'holding', action: { type: 'hold_ground' } },
      snapshot,
      label,
    ).target,
    '杰克 · 维和步兵',
  );
  roster.syncSquad('one', 'defense', ['miller-unit']);
  assert.equal(roster.view.squads[0]?.name, resolved.squad.name);
  assert.equal(roster.view.squads[0]?.membershipVersion, 2);
  assert.deepEqual(roster.resolve('one', '鹰眼一队', 1), { ok: false, reason: 'no_available_members' });
  roster.syncSquad('one', 'second', ['jack-unit']);
  const second = roster.resolve('one', '游隼两队', 1);
  assert.ok(second.ok && second.kind === 'squad');
  assert.equal(second.squad.name, '游隼二队');
});

test('native roster names units outside the detail limit without granting controls and keeps identity through ownership changes', () => {
  const roster = new MatchRoster(() => {});
  const unit = rosterUnit('7', { nativeId: 7 });
  const identity = { observationId: '77', typeId: 'HammerTank', name: '铁锤坦克', faction: 'soviet' } as const;
  const initial = rosterSnapshot(1, [unit], { unitCount: 2, unitRoster: [identity] });
  roster.receive(rosterFeed(initial, 'native'), true, true);
  assert.equal(roster.view.units.find(entry => entry.id === '77')?.name, '伊万');
  assert.equal(roster.view.units.find(entry => entry.id === '77')?.detailed, false);
  assert.deepEqual(roster.resolve('one', '伊万', 1), { ok: false, reason: 'unit_unavailable' });

  roster.receive(
    rosterFeed(
      rosterSnapshot(2, [{ ...unit, name: '维和步兵部署形态' }], {
        allies: [
          {
            player: { id: 2, faction: 'japan', credits: null },
            unitCount: 1,
            units: [rosterUnit('77', { name: '铁锤坦克' })],
          },
        ],
      }),
      'native',
    ),
    true,
    true,
  );
  assert.equal(roster.labelForUnit('one', '7'), '杰克 · 维和步兵部署形态');
  assert.equal(roster.view.units.find(entry => entry.id === '77')?.ownerId, 2);
  assert.equal(roster.view.units.find(entry => entry.id === '77')?.faction, 'soviet');
  assert.deepEqual(roster.resolve('one', '杰克', 1), { ok: false, reason: 'snapshot_unavailable' });
  assert.deepEqual(roster.resolve('one', '伊万', 2), { ok: false, reason: 'not_controllable' });
  const resolved = roster.resolve('one', 'ＪＡＣＫ', 2);
  assert.ok(resolved.ok && resolved.kind === 'unit');
  assert.deepEqual(resolved.control, { nativeId: 7 });
});

test('roster keeps departed names reserved until match end and blocks commands against stale or changed matches', () => {
  const roster = new MatchRoster(() => {});
  const unit = (i: number) => rosterUnit(`unit-${i}`, { control: { instanceId: `unit-${i}`, stance: 'guard' } });
  roster.receive(rosterFeed(rosterSnapshot(1, [unit(1)])), true, false);
  roster.receive(
    rosterFeed(
      rosterSnapshot(
        2,
        Array.from({ length: 100 }, (_, i) => unit(i + 2)),
      ),
    ),
    true,
    false,
  );
  assert.deepEqual(roster.resolve('one', '杰克', 2), { ok: false, reason: 'unit_unavailable' });
  assert.deepEqual(
    roster.view.units.slice(0, 100).map(entry => entry.name),
    unitNames.allies.map(([name]) => name),
  );
  assert.equal(roster.labelForUnit('one', 'unit-101'), '杰克二号 · 维和步兵');
  const resolved = roster.resolve('one', '杰克 2 号', 2);
  assert.ok(resolved.ok && resolved.kind === 'unit');
  assert.equal(resolved.unit.id, 'unit-101');

  roster.receive(rosterFeed(rosterSnapshot(2, [unit(101)], { freshness: 'stale' })), false, false);
  assert.deepEqual(roster.resolve('one', '杰克二号', 2), { ok: false, reason: 'snapshot_unavailable' });
  assert.equal(roster.labelForUnit('one', 'unit-1'), '杰克 · 维和步兵');
  const next = rosterSnapshot(1, [unit(101)], { matchId: 'two' });
  roster.receive(rosterFeed(next), true, false);
  assert.equal(roster.labelForUnit('two', 'unit-101'), '杰克 · 维和步兵');
  assert.deepEqual(roster.resolve('one', '杰克二号', 2), { ok: false, reason: 'match_changed' });
  const feed = rosterFeed(next);
  assert.ok(feed.connection === 'connected');
  roster.receive(
    { ...feed, status: { ...feed.status, matchId: null, gamePhase: 'menu' }, snapshot: null },
    false,
    false,
  );
  assert.deepEqual(roster.view, { matchId: null, fresh: false, units: [], squads: [] });
});
