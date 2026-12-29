import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { LiveSession } from '@runtime/live-session';
import { MatchControl } from '@runtime/control';
import type { CommandHistoryChange } from '../../command-history';
import type { Feed, BuildingOrder, Snapshot } from '../../feed';
import { abilityTargets } from '../../ability-targets';
import { readFrame, sendIntent } from '@runtime/adapters/bridge-adapter';
import { CommandGate } from '@runtime/core/command-executor';
import { BotManager } from '@runtime/bot/manager';
import type { Submission } from '@runtime/core/contracts';
import { CommandJournal, manualCommandResult } from '../command-journal';
import { describeAgent, describeManual } from '../command-labels';
import { MatchRoster } from '../match-roster';
import { parseUnitOrder, unitOrderFailure } from '../unit-order';
import { normalizeCallsign, spokenNumber, squadNames, unitNames } from '../roster-names';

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

const sessionMatch = '0d7939cb-63a0-4b8c-a743-c1fd75346b25';
const sessionLease = '31192056-8410-4a2c-b716-3d64b0dfad4c';
const conflictId = '9f3f2029-1d3c-4125-a35d-b65fe757e4da';

function desktopSession(t: TestContext, confirmTakeover?: () => Promise<boolean>) {
  let offline = false;
  let sequence = 1;
  const errors: string[] = [];
  const live = new LiveSession({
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
    rosterFeed(
      rosterSnapshot(sequence, units, {
        matchId: sessionMatch,
        capturedAt: new Date().toISOString(),
      }),
    ),
  );
  const terrain = {
    name: 'test',
    width: 400,
    height: 100,
    step: 100,
    columns: 5,
    rows: 2,
    waterHeight: 0,
    elevations: Array(10).fill(10),
  };
  t.mock.getter(live.client, 'matchMap', () => ({ matchId: sessionMatch, terrain }));
  live.agent.receive(live.frame());
  return {
    live,
    errors,
    advance() {
      ++sequence;
      live.agent.receive(live.frame());
    },
    setOffline(value: boolean) {
      offline = value;
      if (value) live.pause();
    },
  };
}

test('an offline operation cancels queued manual input even if it finishes before the preceding order', async t => {
  const { live, advance, setOffline, errors } = desktopSession(t);
  live.agent.selectBot(
    () =>
      new BotManager('move', {
        async step({ snapshot }) {
          return {
            type: 'decision',
            actions: [{ type: 'move', unitId: snapshot.units[0].id, target: { x: 100, y: 50 } }],
            elapsedMs: 0,
            logs: [],
          };
        },
        end() {},
      }),
    live.frame(),
  );
  await new Promise(resolve => setImmediate(resolve));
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
      return Response.json({ matchId: sessionMatch, leaseId: sessionLease });
    }
    requests.push(new Headers(options.headers).get('X-RA3-Control') ?? 'missing');
    return sending;
  });
  const enabled = await live.enable(sessionMatch, () => live.agent.setMode('control', sessionMatch));
  assert.equal(enabled.mode, 'control');
  advance();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, ['acquire', sessionLease]);
  const run = async () => {
    requests.push('manual');
    return 'sent';
  };
  const queued = live.manual(sessionMatch, run, 'busy');
  setOffline(true);
  assert.equal(await live.manual(sessionMatch, run, 'busy'), 'busy');
  setOffline(false);
  finish(Response.json({ status: 'applied', sequence: 3 }));
  assert.equal(await queued, 'busy');
  assert.deepEqual(requests, ['acquire', sessionLease, 'release']);
  assert.equal(await live.manual('other', run, 'busy'), 'busy');
  assert.equal(await live.manual(sessionMatch, run, 'busy'), 'sent');
  assert.deepEqual(requests.slice(3), ['acquire', 'manual', 'release']);
  assert.deepEqual(errors, []);
});

test('manual receipts must match the issuing source and advance the snapshot seen at send time', async t => {
  const { live, advance } = desktopSession(t);
  const order = { matchId: sessionMatch, unitId: 'lead', action: { type: 'set_stance', stance: 'guard' } } as const;
  let receipt = { status: 'submitted', sequence: 2 };
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/v1/control')) {
      if (JSON.parse(String(options.body)).action === 'release') return new Response(null, { status: 204 });
      return Response.json({ matchId: sessionMatch, leaseId: sessionLease });
    }
    return Response.json(receipt);
  });
  assert.equal(await live.client.control.acquire(sessionMatch), undefined);
  const unknown = { ok: false, reason: 'command_unconfirmed' };
  assert.deepEqual(await live.client.orderUnit(order), unknown);
  receipt = { status: 'applied', sequence: 1 };
  assert.deepEqual(await live.client.orderUnit(order), unknown);
  receipt = { status: 'applied', sequence: 2 };
  const pending = live.client.orderUnit(order);
  advance();
  assert.deepEqual(await pending, { ok: true, receipt });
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
    if (body.action === 'acquire') return Response.json({ reason: 'control_busy', conflictId }, { status: 409 });
    if (body.action === 'release') return new Response(null, { status: 204 });
    return Response.json({ matchId: sessionMatch, leaseId: sessionLease });
  });
  const run = async () => live.client.control.token(sessionMatch) ?? 'missing';
  assert.equal(await live.manual(sessionMatch, run, 'busy'), sessionLease);
  assert.deepEqual(requests, [
    { action: 'acquire', matchId: sessionMatch },
    { action: 'take_over', matchId: sessionMatch, conflictId },
    { action: 'release', matchId: sessionMatch, leaseId: sessionLease },
  ]);
  pause = true;
  assert.equal(await live.manual(sessionMatch, run, 'busy'), 'busy');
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
    return Response.json({ matchId: sessionMatch, leaseId: sessionLease });
  });
  const enabling = live.enable(sessionMatch, () => assert.fail('cancelled command gained control'));
  setOffline(true);
  setOffline(false);
  grant();
  assert.equal((await enabling).mode, 'paused');
  assert.deepEqual(requests, ['acquire', 'release']);
  assert.deepEqual(errors, []);
  assert.equal(live.client.control.token(sessionMatch), undefined);
});

test('closing the live session waits for the last worker and surfaces its cleanup error', async () => {
  const errors: unknown[] = [];
  const live = new LiveSession({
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
      return { ok: true, receipt: { status: 'applied', sequence: 3 } } as const;
    },
    async orderBuilding() {
      throw new Error('wrong action');
    },
  };
  const intent = {
    matchId: 'one',
    sequence: 1,
    unitId: 'second',
    action: { type: 'set_stance', stance: 'hold_ground' },
    label: 'guard',
  } as const;
  assert.deepEqual(await sendIntent(client, intent, 750, false), { kind: 'busy', reason: 'snapshot_changed' });
  assert.equal(calls, 0);
  assert.deepEqual(await sendIntent(client, { ...intent, sequence: 2 }, 750, false), {
    kind: 'submitted',
    sequence: 3,
  });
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
  const orders: BuildingOrder[] = [];
  const client = {
    feed,
    async orderUnit() {
      throw new Error('wrong action');
    },
    async orderBuilding(order: BuildingOrder) {
      orders.push(order);
      return { ok: true, receipt: { status: 'submitted', sequence: 3 } } as const;
    },
  };
  const intent = {
    matchId: 'one',
    sequence: 2,
    buildingId: '42',
    label: 'train',
    action: { type: 'train', count: 1, kind: 'javelin' },
  } as const;
  assert.deepEqual(await sendIntent(client, intent, 750, false), {
    kind: 'unavailable',
    reason: 'production_unavailable',
  });
  assert.deepEqual(await sendIntent(client, intent, 750, true), { kind: 'submitted', sequence: 3 });
  assert.deepEqual(orders, [
    { matchId: 'one', buildingId: '42', action: { type: 'train', count: 1, typeId: '0x9C5D3BB8' } },
  ]);
});

test('adapter translates native structure commands and submits placement only from a ready queue', async () => {
  const position = { x: 200, y: 100, z: 10 };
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
  const orders: BuildingOrder[] = [];
  const client = {
    feed,
    async orderUnit() {
      throw new Error('wrong action');
    },
    async orderBuilding(order: BuildingOrder) {
      orders.push(order);
      return { ok: true, receipt: { status: 'submitted', sequence: snapshot.sequence + 1 } } as const;
    },
  };
  const intent = {
    matchId: 'one',
    sequence: 2,
    buildingId: '42',
    label: 'build',
    action: { type: 'build', kind: 'power_plant' },
  } as const;
  const place = {
    ...intent,
    action: { ...intent.action, type: 'place', position },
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
      { type: 'place', typeId: types[0], position },
    ],
  );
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
  for (const status of ['submitted', 'applied'] as const) {
    assert.deepEqual(manualCommandResult({ ok: true, receipt: { status, sequence: 2 } }, true), { state: 'submitted' });
  }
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
  for (const reason of ['command_unconfirmed', 'request_failed'] as const) {
    assert.deepEqual(manualCommandResult({ ok: false, reason }, true), { state: 'unknown', reason });
  }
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

test('manual tactical orders preserve modes and recheck every actor before handoff', () => {
  const matchId = 'one',
    unitId = '12',
    target = { x: 3300, y: 2800 };
  const lead = rosterUnit('lead', { nativeId: 12, nativeControl: { stance: 'guard' } });
  const wing = rosterUnit('wing', { nativeId: 13, nativeControl: { stance: 'guard' } });
  const feed = rosterFeed(rosterSnapshot(1, [lead, wing]), 'native');
  const move = { type: 'move', mode: 'force', target } as const;
  const first = { ...move, unitId };
  const steps = [first, { ...first, unitId: '13' }];
  const route = { matchId, unitId, action: { type: 'route' as const, mode: 'plan' as const, steps } };
  const group = {
    matchId,
    unitId,
    action: { type: 'formation' as const, members: ['13'], target, columns: 2, angle: 1 },
  };
  for (const order of [group, route, { matchId, unitId, action: move }]) {
    assert.deepEqual(parseUnitOrder(order), order);
    assert.equal(unitOrderFailure(feed, order, true), undefined);
  }
  assert.equal(parseUnitOrder({ ...route, action: { ...route.action, mode: 'waypoints' } }), undefined);
  assert.equal(parseUnitOrder({ ...group, action: { ...group.action, members: ['13', '13'] } }), undefined);
  const ambiguous = { ...move, direction: 'up' };
  assert.equal(parseUnitOrder({ matchId, unitId, action: ambiguous }), undefined);
  wing.containment = 'garrisoned';
  for (const order of [route, group]) assert.equal(unitOrderFailure(feed, order, true), 'unit_contained');
});

test('group IPC rejects nested commands and rechecks all members before takeover', () => {
  const health = { current: 150, max: 150 };
  const map = {
    matchId: 'one',
    terrain: {
      name: 'demo',
      width: 4000,
      height: 4000,
      step: 4000,
      columns: 2,
      rows: 2,
      waterHeight: 0,
      elevations: [10, 10, 10, 10],
    },
  };
  const lead = rosterUnit('lead', { nativeId: 12, nativeControl: { stance: 'guard' }, health });
  const wing = rosterUnit('wing', { nativeId: 13, nativeControl: { stance: 'guard' }, health });
  const feed = rosterFeed(rosterSnapshot(1, [lead, wing]), 'native');
  const target = { x: 3300, y: 2800 };
  const action = {
    type: 'group' as const,
    members: ['13'],
    order: { type: 'move' as const, mode: 'attack' as const, target },
  };
  const order = { matchId: 'one', unitId: '12', action };
  assert.deepEqual(parseUnitOrder(order), order);
  assert.equal(unitOrderFailure(feed, order, true), 'snapshot_unavailable');
  assert.equal(unitOrderFailure(feed, order, true, { ...map, matchId: 'next' }), 'snapshot_unavailable');
  assert.equal(unitOrderFailure(feed, order, true, map), undefined);
  target.x = 4500;
  assert.equal(unitOrderFailure(feed, order, true, map), 'invalid_point');
  target.x = 3300;
  wing.health = null;
  assert.equal(unitOrderFailure(feed, order, true, map), 'unit_unavailable');
  wing.health = health;
  for (const invalid of [
    { order: action },
    { order: { type: 'move', target, mode: 'force' } },
    { members: [] },
    { members: ['12'] },
    { members: ['13', '13'] },
    { members: Array.from({ length: 32 }, (_, i) => String(i + 100)) },
  ])
    assert.equal(parseUnitOrder({ ...order, action: { ...action, ...invalid } } as unknown as typeof order), undefined);
  wing.containment = 'garrisoned';
  assert.equal(unitOrderFailure(feed, order, true, map), 'unit_contained');
  delete wing.containment;
  wing.nativeId = 27;
  assert.equal(unitOrderFailure(feed, order, true, map), 'unit_unavailable');
});

test('manual Yari targeting rechecks visibility, identity and surface form before taking control', () => {
  const ability = { id: 'kamikaze', label: '自爆突袭', target: 'enemy_vehicle' } as const;
  const health = { current: 100, max: 100 };
  const actor = rosterUnit('12', {
    typeId: '0xCEDA61FD',
    nativeId: 12,
    health,
    nativeControl: { abilities: [ability] },
  });
  const enemy = rosterUnit('13', {
    typeId: '0x8D0A384A',
    health,
    targetId: 13,
    targetKind: 'vehicle',
    localVisibility: 'visible',
    overWater: true,
    submerged: false,
    airborne: false,
  });
  const snapshot = rosterSnapshot(1, [actor], { enemies: [{ playerId: 2, unitCount: 1, units: [enemy] }] });
  const feed = rosterFeed(snapshot, 'native');
  const action = { type: 'use_ability', abilityId: ability.id, target: { type: 'unit', targetId: '13' } } as const;
  const order = { matchId: snapshot.matchId, unitId: '12', action };
  assert.deepEqual(abilityTargets(snapshot, actor, ability), [enemy]);
  assert.deepEqual(parseUnitOrder(order), order);
  assert.equal(unitOrderFailure(feed, order, true), undefined);
  // A group must never contain an ability or implicitly take over the rest of the fleet.
  const nested = { ...order, action: { type: 'group', members: ['14'], order: action } };
  assert.equal(parseUnitOrder(nested as unknown as typeof order), undefined);
  const invalid: Partial<RosterUnit>[] = [
    { submerged: true },
    { submerged: undefined },
    { airborne: true },
    { airborne: undefined },
    { overWater: false },
    { typeId: '0x07B91527' },
    { targetKind: 'infantry' },
    { localVisibility: 'hidden' },
    { localVisibility: 'unknown' },
    { containment: 'transported' },
    { observationId: '31' },
    { health: null },
  ];
  for (const fields of invalid) {
    snapshot.enemies![0].units = [{ ...enemy, ...fields }];
    assert.deepEqual(abilityTargets(snapshot, actor, ability), []);
    assert.equal(unitOrderFailure(feed, order, true), 'target_unavailable');
  }
  snapshot.enemies = [];
  snapshot.allies = [{ player: { ...snapshot.player, id: 3 }, unitCount: 1, units: [enemy] }];
  assert.equal(unitOrderFailure(feed, order, true), 'target_unavailable');
});

test('manual naval powers enforce advertised target types, current water state and same-match terrain', () => {
  const actor = rosterUnit('12', { nativeId: 12, health: { current: 100, max: 100 }, overWater: true });
  const feed = rosterFeed(rosterSnapshot(1, [actor]), 'native');
  for (const [typeId, abilityId] of [
    ['0xB142DEC6', 'transform'],
    ['0x1A2CA9AB', 'torpedo_spread'],
    ['0x8D0A384A', 'super_torpedoes'],
    ['0xAFF62E78', 'tesla_nova'],
  ]) {
    actor.typeId = typeId;
    actor.nativeControl = { abilities: [{ id: abilityId, label: abilityId, target: 'none' }] };
    const action = { type: 'use_ability', abilityId, target: { type: 'none' } } as const;
    const order = { matchId: 'one', unitId: '12', action };
    assert.equal(unitOrderFailure(feed, order, true), undefined);
    const wrong = { ...action, target: { type: 'unit' as const, targetId: '13' } };
    assert.equal(unitOrderFailure(feed, { ...order, action: wrong }, true), 'target_unavailable');
    if (abilityId === 'tesla_nova') {
      actor.overWater = false;
      assert.equal(unitOrderFailure(feed, order, true), 'command_rejected');
      actor.overWater = true;
    }
    actor.nativeControl = {};
    assert.equal(unitOrderFailure(feed, order, true), 'command_rejected');
  }
  actor.typeId = '0xFC5E3314';
  actor.nativeControl = { abilities: [{ id: 'ramming_speed', label: '撞击速度', target: 'position' }] };
  const action = {
    type: 'use_ability',
    abilityId: 'ramming_speed',
    target: { type: 'position', x: 5, y: 5, z: 0 },
  } as const;
  const order = { matchId: 'one', unitId: '12', action };
  const terrain = {
    name: 'sea',
    width: 10,
    height: 10,
    step: 10,
    columns: 2,
    rows: 2,
    waterHeight: 0,
    elevations: [-1, -1, -1, -1],
  };
  assert.equal(unitOrderFailure(feed, order, true), 'snapshot_unavailable');
  assert.equal(unitOrderFailure(feed, order, true, { matchId: 'next', terrain }), 'snapshot_unavailable');
  assert.equal(unitOrderFailure(feed, order, true, { matchId: 'one', terrain }), undefined);
  terrain.elevations.fill(1);
  assert.equal(unitOrderFailure(feed, order, true, { matchId: 'one', terrain }), 'invalid_point');
});

test('the naval target filter preserves friendly disguise and enemy land shrink targets', () => {
  const health = { current: 100, max: 100 };
  const actor = rosterUnit('12', { nativeId: 12, health });
  const friend = rosterUnit('13', { targetId: 13, nativeId: 13, health, targetKind: 'infantry' });
  const tank = rosterUnit('14', {
    targetId: 14,
    health,
    targetKind: 'vehicle',
    typeId: '0x07B91527',
    localVisibility: 'visible',
    overWater: false,
  });
  const snapshot = rosterSnapshot(1, [actor, friend], { enemies: [{ playerId: 2, unitCount: 1, units: [tank] }] });
  const disguise = { id: 'disguise', label: '伪装', target: 'infantry' } as const;
  const shrink = { id: 'shrink_ray', label: '缩小光线', target: 'enemy_vehicle' } as const;
  assert.deepEqual(abilityTargets(snapshot, actor, disguise), [friend]);
  assert.deepEqual(abilityTargets(snapshot, actor, shrink), [tank]);
});

test('manual orders use only the current source control ID and check containment before handoff', () => {
  const matchId = 'one';
  const demoUnit = rosterUnit('demo-row', { control: { instanceId: 'demo-id', stance: 'guard', alternate: false } });
  const nativeUnit = rosterUnit('native-row', { nativeId: 12, nativeControl: { stance: 'guard' } });
  const demo = rosterFeed(rosterSnapshot(1, [demoUnit]));
  const native = rosterFeed(rosterSnapshot(1, [nativeUnit]), 'native');
  const move = { matchId, unitId: '12', action: { type: 'move', direction: 'right' } } as const;
  assert.deepEqual(parseUnitOrder(move), move);
  assert.equal(parseUnitOrder({ ...move, unitId: 12 } as unknown as typeof move), undefined);
  const ambiguous = { ...move, action: { ...move.action, target: { x: 5, y: 10 } } };
  assert.equal(parseUnitOrder(ambiguous), undefined);
  assert.equal(unitOrderFailure(native, move, true), undefined);
  assert.equal(unitOrderFailure(native, move, false), 'unsupported_source');
  assert.equal(unitOrderFailure(native, { ...move, unitId: 'native-row' }, true), 'unit_unavailable');
  assert.equal(unitOrderFailure(demo, { ...move, unitId: 'demo-row' }, false), 'unit_unavailable');
  assert.equal(unitOrderFailure(demo, { ...move, unitId: 'demo-id' }, false), undefined);
  const unload = { ...move, action: { type: 'unload' } } as const;
  assert.equal(unitOrderFailure(native, unload, true), 'not_contained');
  nativeUnit.containment = 'garrisoned';
  assert.equal(unitOrderFailure(native, move, true), 'unit_contained');
  assert.equal(unitOrderFailure(native, unload, true), 'command_unavailable');
  nativeUnit.unloadContainerId = 77;
  assert.equal(unitOrderFailure(native, unload, true), undefined);
  assert.equal(unitOrderFailure(native, { ...unload, matchId: 'old' }, true), 'match_changed');
});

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
    for (const name of names) {
      const normalized = normalizeCallsign(name);
      assert.ok(normalized && !known.has(normalized), `Invalid or duplicate squad callsign ${name}`);
      known.add(normalized);
    }
    const squads = names.map((_, index) => ({ id: `squad-${index + 1}`, memberIds: ['member'] }));
    roster.syncSquads('one', squads);
    assert.deepEqual(
      roster.view.squads.map(squad => squad.name),
      names.map((name, index) => `${name}${spokenNumber(index + 1)}队`),
    );
    roster.syncSquads('one', [...squads, { id: 'squad-51', memberIds: ['member'] }]);
    assert.equal(roster.view.squads[50].name, `${names[0]}五十一队`);
    assert.equal(roster.view.squads[0].name, `${names[0]}一队`);
  }
});

test('roster uses faction names for visible units of each player and tracks active squads', () => {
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
  roster.syncSquads('one', [{ id: 'defense', memberIds: ['jack-unit', 'miller-unit'] }]);
  assert.equal(roster.view.squads[0].name, '鹰眼一队');
  assert.deepEqual(roster.view.squads[0].memberIds, ['jack-unit', 'miller-unit']);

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
      {
        matchId: 'one',
        sequence: 1,
        unitId: 'jack-unit',
        label: 'guard',
        action: { type: 'set_stance', stance: 'hold_ground' },
      },
      snapshot,
      label,
    ).target,
    '杰克 · 维和步兵',
  );
  const defense = { id: 'defense', memberIds: ['miller-unit'] };
  roster.syncSquads('one', [defense]);
  assert.equal(roster.view.squads[0].name, '鹰眼一队');
  assert.equal(roster.view.squads[0].membershipVersion, 2);
  roster.syncSquads('one', [{ id: 'second', memberIds: ['jack-unit'] }]);
  roster.syncSquads('other', []);
  assert.deepEqual(
    roster.view.squads.map(squad => squad.name),
    ['游隼二队'],
  );
  roster.syncSquads('one', [defense]);
  assert.equal(roster.view.squads[0].name, '鹰眼一队');
  roster.syncSquads('one', []);
  assert.deepEqual(roster.view.squads, []);
});

test('native roster names units outside the detail limit without granting controls and keeps identity through ownership changes', () => {
  const roster = new MatchRoster(() => {});
  const unit = rosterUnit('7', { nativeId: 7 });
  const identity = { observationId: '77', typeId: 'HammerTank', name: '铁锤坦克', faction: 'soviet' } as const;
  const initial = rosterSnapshot(1, [unit], { unitCount: 2, unitRoster: [identity] });
  roster.receive(rosterFeed(initial, 'native'), true, true);
  assert.equal(roster.view.units.find(entry => entry.id === '77')?.name, '伊万');
  assert.equal(roster.view.units.find(entry => entry.id === '77')?.detailed, false);
  assert.equal(roster.view.units.find(entry => entry.id === '77')?.availability, 'unobserved');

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
  assert.equal(roster.view.units.find(entry => entry.id === '77')?.availability, 'read_only');
  assert.equal(roster.view.units.find(entry => entry.id === '7')?.availability, 'ready');
});

test('roster keeps departed names reserved until match end and tracks snapshot freshness across matches', () => {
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
  assert.equal(roster.view.units[0].present, false);
  assert.equal(roster.view.units[0].availability, 'unobserved');
  assert.deepEqual(
    roster.view.units.slice(0, 100).map(entry => entry.name),
    unitNames.allies.map(([name]) => name),
  );
  assert.equal(roster.labelForUnit('one', 'unit-101'), '杰克二号 · 维和步兵');
  assert.equal(roster.view.fresh, true);

  roster.receive(rosterFeed(rosterSnapshot(2, [unit(101)], { freshness: 'stale' })), false, false);
  assert.equal(roster.view.fresh, false);
  assert.equal(roster.labelForUnit('one', 'unit-1'), '杰克 · 维和步兵');
  const next = rosterSnapshot(1, [unit(101)], { matchId: 'two' });
  roster.receive(rosterFeed(next), true, false);
  assert.equal(roster.labelForUnit('two', 'unit-101'), '杰克 · 维和步兵');
  assert.equal(roster.labelForUnit('one', 'unit-101'), undefined);
  assert.equal(roster.view.fresh, true);
  const feed = rosterFeed(next);
  assert.ok(feed.connection === 'connected');
  roster.receive(
    { ...feed, status: { ...feed.status, matchId: null, gamePhase: 'menu' }, snapshot: null },
    false,
    false,
  );
  assert.deepEqual(roster.view, { matchId: null, fresh: false, units: [], squads: [] });
});

test('building command history keeps the task label supplied by the bot', () => {
  const task = { matchId: 'one', sequence: 1, buildingId: '42', label: '基地防守' };
  const commands = [
    describeAgent({ ...task, action: { type: 'train', count: 1, kind: 'javelin' } }, null),
    describeAgent({ ...task, action: { type: 'build', kind: 'power_plant' } }, null),
    describeAgent({ ...task, action: { type: 'upgrade_clearance' } }, null),
  ];
  for (const command of commands) assert.deepEqual(command.details, [task.label]);
});

test('command history distinguishes buying Advanced Aeronautics from activating a power', () => {
  const protocolId = 3714862171;
  const matchId = 'one';
  const agent = describeAgent(
    { matchId, sequence: 1, protocolId, action: { type: 'select_protocol' }, label: '先进航空学' },
    null,
  );
  assert.equal(agent.target, '协议');
  assert.equal(agent.targetId, String(protocolId));
  assert.equal(agent.action, '选择先进航空学');
  const manual = describeManual({ matchId, action: { type: 'select_protocol', protocolId } }, null);
  assert.equal(manual.action, agent.action);
  assert.equal(
    describeManual({ matchId, action: { type: 'activate_protocol', protocolId: 1 } }, null).action,
    '释放协议',
  );
});
