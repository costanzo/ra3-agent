import { botBanner, flatTerrain, recorded } from './fixtures';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { autoReinforcement, compose, nextStep, opening, scout, sentry, type Behavior } from '../../sdk/src';
import { catalogVersion } from '../../sdk/src/catalog';
import { AgentRuntime } from '../../runtime/src/core/runtime';
import { BridgeClient } from '../../runtime/src/bridge-client';
import type { SoundSettings, SoundStatus } from '../../runtime/src/feed';
import { readFrame } from '../../runtime/src/adapters/bridge-adapter';
import type { Intent, ReadyFrame } from '../../runtime/src/core/contracts';
import { BotManager, scriptBotFactory } from '../../runtime/src/bot/manager';
import { BotProcess } from '../../runtime/src/bot/process';
import { Recorder } from '../../runtime/src/bot/recorder';
import { replay } from '../../runtime/src/bot/replay';
import type { Decision, Step } from '../../runtime/src/bot/protocol';
import type { Action } from '../../sdk/src';

test('Bridge orders share lease headers, require full receipts and never resend ambiguous commands', async t => {
  const matchId = '3a091702-f334-4d24-b418-1661ef700176';
  const leaseId = '8a661431-ccc1-4a4d-80d8-7fa303b5cdfb';
  const writes: { path: string; token: string | null; body: unknown }[] = [];
  const lost: string[] = [];
  const client = new BridgeClient(
    () => {},
    reason => lost.push(reason),
  );
  t.after(() => client.stop());
  const unit = { matchId, unitId: '123', action: { type: 'move', direction: 'up' } } as const;
  const building = { matchId, buildingId: '10', action: { type: 'train', typeId: 'Peacekeeper', count: 5 } } as const;
  const player = { matchId, action: { type: 'activate_protocol', protocolId: 123 } } as const;
  const receipt = { status: 'submitted', sequence: 2 };
  let response = Response.json(receipt);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(String(init.body));
    if (path === '/v1/control') {
      if (body.action === 'release') return new Response(null, { status: 204 });
      return Response.json({ matchId, leaseId });
    }
    writes.push({ path, token: new Headers(init.headers).get('X-RA3-Control'), body });
    return response;
  });
  assert.deepEqual(await client.orderUnit(unit), { ok: false, reason: 'control_lost' });
  assert.equal(await client.control.acquire(matchId), undefined);
  assert.deepEqual(await client.orderUnit(unit), { ok: true, receipt });
  const applied = { status: 'applied', sequence: 3 };
  response = Response.json(applied);
  assert.deepEqual(await client.orderBuilding(building), { ok: true, receipt: applied });
  response = Response.json({ reason: 'protocol_unavailable' }, { status: 409 });
  assert.deepEqual(await client.orderPlayer(player), { ok: false, reason: 'protocol_unavailable' });
  assert.deepEqual(writes, [
    { path: '/v1/unit-command', token: leaseId, body: unit },
    { path: '/v1/building-command', token: leaseId, body: building },
    { path: '/v1/player-command', token: leaseId, body: player },
  ]);
  for (const invalid of [
    new Response(null, { status: 204 }),
    Response.json({ sequence: 2 }),
    Response.json({ ...receipt, sequence: 0 }),
    Response.json({ ...receipt, status: 'done' }),
    Response.json({ ...receipt, reason: 'control_lost' }),
    Response.json({ reason: 'unknown' }, { status: 409 }),
    Response.json({ reason: 'control_lost' }, { status: 500 }),
    Response.json({ reason: 'control_lost', sequence: 1 }, { status: 409 }),
    Response.json({ reason: 'target_unavailable' }, { status: 422 }),
  ]) {
    response = invalid;
    const count: number = writes.length;
    assert.deepEqual(await client.orderBuilding(building), { ok: false, reason: 'request_failed' });
    assert.equal(writes.length, count + 1);
  }
  assert.equal(client.control.token(matchId), leaseId);
  response = Response.json({ reason: 'target_unavailable' }, { status: 422 });
  assert.deepEqual(await client.orderUnit(unit), { ok: false, reason: 'target_unavailable' });
  response = Response.json({ reason: 'control_lost' }, { status: 409 });
  assert.deepEqual(await client.orderPlayer(player), { ok: false, reason: 'control_lost' });
  assert.deepEqual(lost, ['control_lost']);
  assert.equal(client.control.token(matchId), undefined);
});

test('Bridge accepts only control responses for the requested lease operation', async t => {
  const matchId = '3a091702-f334-4d24-b418-1661ef700176';
  const leaseId = '8a661431-ccc1-4a4d-80d8-7fa303b5cdfb';
  const client = new BridgeClient(() => {});
  let response = Response.json({ matchId, leaseId });
  t.mock.method(globalThis, 'fetch', async () => response);
  for (const invalid of [
    new Response(null, { status: 204 }),
    Response.json({ matchId, leaseId: leaseId.replaceAll('-', '') }),
    Response.json({ matchId, leaseId, status: 'applied' }),
    Response.json({ reason: 'control_busy', conflictId: 'invalid' }, { status: 409 }),
    Response.json({ reason: 'control_lost' }, { status: 403 }),
  ]) {
    response = invalid;
    assert.equal(await client.control.acquire(matchId), 'request_failed');
    assert.equal(client.control.token(matchId), undefined);
  }
  response = Response.json({ matchId, leaseId });
  assert.equal(await client.control.acquire(matchId), undefined);
  response = Response.json({ matchId, leaseId });
  assert.deepEqual(await client.control.release(), { ok: false, reason: 'request_failed' });
});

test('bot sound waits for audio, respects cancellation and only enables once per request', async t => {
  let sound: SoundStatus = { state: 'unavailable', reason: 'waiting_for_game' };
  const writes: SoundSettings[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/v1/events')) return new Response(null, { status: 404 });
    if (url.endsWith('/v1/status')) return Response.json({ source: 'demo', gamePhase: 'menu' });
    if (options.method === 'PUT') {
      writes.push(JSON.parse(String(options.body)));
      return Response.json({ reason: 'busy' }, { status: 409 });
    }
    return Response.json(sound);
  });
  const events = new EventEmitter();
  const client = new BridgeClient(() => events.emit('poll'));
  t.after(() => client.stop());
  client.enableBackgroundSoundWhenReady();
  client.start();
  await once(events, 'poll');
  client.cancelPendingSoundEnable();
  sound = { state: 'ready', sessionId: 'one', backgroundEnabled: false, output: 'muted' };
  await once(events, 'poll');
  assert.equal(writes.length, 0);

  sound = { state: 'unavailable', reason: 'audio_not_ready' };
  await once(events, 'poll');
  client.enableBackgroundSoundWhenReady();
  sound = { state: 'ready', sessionId: 'two', backgroundEnabled: false, output: 'unmuted' };
  await once(events, 'poll');
  assert.deepEqual(writes, [{ sessionId: 'two', backgroundEnabled: true }]);
  await once(events, 'poll');
  assert.equal(writes.length, 1);

  sound = { ...sound, backgroundEnabled: true, output: 'fading_in' };
  await once(events, 'poll');
  client.enableBackgroundSoundWhenReady();
  sound = { ...sound, backgroundEnabled: false, output: 'muted' };
  await once(events, 'poll');
  assert.equal(writes.length, 1);
  client.enableBackgroundSoundWhenReady();
  client.enableBackgroundSoundWhenReady();
  assert.equal(writes.length, 2);
});

function frame(sequence: number, matchId = 'a'): ReadyFrame {
  return {
    matchId,
    canControl: true,
    canTrain: true,
    canBuild: false,
    world: {
      matchId,
      sequence,
      capturedAt: sequence * 100,
      source: 'demo',
      terrain: flatTerrain(600, 300),
      visibleEnemies: [],
      observedUnits: [
        {
          id: 'one',
          controlId: 'one',
          playerId: 1,
          ownership: 'local',
          contained: false,
          typeId: 'peacekeeper',
          position: { x: 0, y: 0 },
        },
      ],
      soldiers: new Map([['one', { id: 'one', kind: 'peacekeeper', position: { x: 0, y: 0 }, stance: 'guard' }]]),
      production: {
        credits: 1000,
        remainingQueueCost: 0,
        complete: true,
        producers: new Map([['yard', { id: 'yard', options: new Map([['javelin', 300]]), queue: [] }]]),
      },
    },
  };
}

const move: Action = { type: 'move', unitId: 'one', target: { x: 100, y: 50 } };
const train: Action = { type: 'train', count: 1, buildingId: 'yard', kind: 'javelin' };

function setup(outcome: 'submitted' | 'unknown' = 'submitted', autoControl = false, initial = frame(1)) {
  const steps: Step[] = [];
  const sent: Intent[] = [];
  const finish: ((actions: Action[]) => void)[] = [];
  const createBot = () =>
    new BotManager('test', {
      step(input) {
        steps.push(input);
        return new Promise<Decision>(resolve => {
          finish.push(actions => resolve({ type: 'decision', actions, elapsedMs: 1, logs: [] }));
        });
      },
      end() {},
    });
  const agent = new AgentRuntime(
    createBot,
    async intent => {
      sent.push(intent);
      return { kind: outcome };
    },
    () => {},
  );
  agent.receive(initial, autoControl);
  return { agent, steps, sent, finish };
}

test('automatic control uses the first eligible frame, even while a preview is running', async () => {
  const { agent, steps, finish, sent } = setup('submitted', true);
  await setImmediate();
  assert.equal(steps[0].snapshot.mode, 'control');
  finish[0]([move]);
  await setImmediate();
  assert.equal(sent[0].sequence, 1);

  agent.receive({ ...frame(1, 'b'), canControl: false, canTrain: false }, true);
  await setImmediate();
  assert.equal(steps[1].snapshot.mode, 'observe');
  agent.receive(frame(1, 'b'), true);
  await setImmediate();
  assert.equal(steps.length, 2);
  finish[1]([move]);
  await setImmediate();
  assert.equal(sent.length, 1);
  assert.equal(steps[2].snapshot.mode, 'control');
  assert.equal(steps[2].resetEvents, true);
  finish[2]([move]);
  await setImmediate();
  assert.equal(sent[1].matchId, 'b');
  agent.receive(frame(1, 'c'), true);
  await setImmediate();
  assert.equal(steps[3].snapshot.mode, 'control');
  finish[3]([]);
  agent.close();
});

test('host filters squad membership, retains unrelated teams on takeover and clears stale data', async () => {
  const inputs: Step[] = [];
  const createBot = () =>
    new BotManager('teams', {
      async step(input) {
        inputs.push(input);
        return {
          type: 'decision',
          actions: [],
          elapsedMs: 0,
          logs: [],
          squads: [
            { id: 'a', memberIds: ['one', 'gone'] },
            { id: 'b', memberIds: ['one', 'two', 'dead'] },
          ],
        };
      },
      end() {},
    });
  const agent = new AgentRuntime(
    createBot,
    () => undefined,
    () => {},
  );
  const tick = async (sequence: number) => {
    const next = frame(sequence);
    const unit = next.world.soldiers.get('one')!;
    agent.receive({
      ...next,
      world: {
        ...next.world,
        soldiers: new Map([
          ...next.world.soldiers,
          ['two', { ...unit, id: 'two' }],
          ['dead', { ...unit, id: 'dead', health: { current: 0, max: 10 } }],
        ]),
      },
    });
    await setImmediate();
  };
  const groups = [
    { id: 'a', memberIds: ['one'] },
    { id: 'b', memberIds: ['two'] },
  ];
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
  next.world = {
    ...next.world,
    soldiers: new Map([['one', { ...next.world.soldiers.get('one')!, position: { x: 100, y: 0 } }]]),
  };
  agent.receive(next);
  await setImmediate();
  assert.deepEqual(
    steps[2].results.map(item => item.status),
    ['skipped', 'submitted', 'confirmed'],
  );
  agent.close();
});

test('the Bot receives destination progress and manual interruption, and stale frames clear it', async () => {
  const { agent, finish, steps, sent } = setup();
  const target = { x: 350, y: 90 };
  const action: Action = { type: 'move', unitId: 'one', target };
  const sample = async (sequence: number, x: number) => {
    const current = frame(sequence);
    current.world = {
      ...current.world,
      soldiers: new Map([['one', { ...current.world.soldiers.get('one')!, position: { x, y: 0 } }]]),
    };
    agent.receive(current);
    await setImmediate();
    return steps.at(-1)!.snapshot.units[0];
  };
  const decide = async (actions: Action[]) => {
    finish.at(-1)!(actions);
    await setImmediate();
  };
  await setImmediate();
  await decide([]);
  agent.setMode('control', 'a');
  await sample(2, 20);
  await decide([action]);
  assert.equal(sent.length, 1);
  assert.equal((await sample(3, 5)).movement?.state, 'moving');
  await decide([action]);
  assert.equal(sent.length, 1);
  agent.takeOver('a', 'one');
  const manual = await sample(4, 50);
  assert.equal(manual.available, false);
  assert.equal(manual.movement?.state, 'interrupted');
  await decide([action]);
  assert.equal(sent.length, 1);
  agent.returnControl('a', 'one');
  await sample(5, 50);
  await decide([action]);
  assert.equal(sent.length, 2);
  assert.equal((await sample(6, 80)).movement?.state, 'moving');
  await decide([]);
  agent.receive({ world: null, matchId: 'a', reason: 'stale' });
  assert.equal((await sample(7, 100)).movement, undefined);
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

test('the hello template keeps the original destination and holds only after arrival', async () => {
  const { agent, steps } = setup();
  await setImmediate();
  agent.close();
  const worker = new BotProcess(resolve('examples/hello-bot/dist/bot.cjs'));
  const original = steps[0].snapshot;
  const target = { x: 100, y: 50 };
  const action: Action = { type: 'move', unitId: 'one', target };
  const tick = (sequence: number, x: number, y: number) =>
    worker.step({
      snapshot: {
        ...original,
        mode: 'control',
        sequence,
        capturedAt: sequence * 100,
        capabilities: { ...original.capabilities, moveTo: true },
        units: [
          {
            ...original.units[0],
            position: { x, y },
            movement: sequence > 1 ? { state: 'moving', target } : undefined,
          },
        ],
      },
      results: sequence === 2 ? [{ id: 'move', status: 'confirmed', action }] : [],
    });
  try {
    assert.deepEqual((await tick(1, 0, 0)).actions, [action]);
    assert.deepEqual((await tick(2, 45, 0)).actions, []);
    assert.deepEqual((await tick(3, 95, 50)).actions, [{ type: 'set_stance', stance: 'hold_ground', unitId: 'one' }]);
  } finally {
    worker.end();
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
      ['static apiVersion=1; onStep(){}', /Bot API v2/],
      ['static apiVersion=2; onStep(){throw Error("failed")}', /failed/],
      ['static apiVersion=2; onStep(){while(true){}}', /超时/],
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

test('a late discard from the previous Bot cannot enter a newly opened recording', async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-recorder-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const recorder = new Recorder(() => {});
  const { agent, steps } = setup();
  await setImmediate();
  agent.close();
  const inactive = recorder.write;
  assert.equal(inactive, undefined);
  const previous = recorder.start(resolve(dir, 'previous.jsonl'));
  previous(steps[0]);
  recorder.close();
  const next = resolve(dir, 'next.jsonl');
  recorder.start(next);
  previous({ type: 'discarded', matchId: 'a', sequence: 1, reason: '已停止' });
  recorder.write?.(steps[0]);
  recorder.close();
  assert.deepEqual(
    readFileSync(next, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line)),
    [
      { ...JSON.parse(JSON.stringify(steps[0])), catalogVersion },
      { type: 'discarded', matchId: 'a', sequence: 1, reason: '录制已停止' },
    ],
  );
});

test('live CLI handles first-frame control, group interruption and recording failures with a real worker', async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-live-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const entry = resolve(dir, 'bot.cjs');
  const mock = resolve(dir, 'bridge.cjs');
  writeFileSync(
    entry,
    botBanner +
      `
    const mark = line => require('node:fs').appendFileSync('trail', line + '\\n')
    module.exports = class {
      static apiVersion = 2
      onStep(frame) {
        mark(frame.mode + '/' + frame.sequence)
        if (process.env.CASE === 'throw') throw Error('first-step-failed')
        if (process.env.CASE === 'control' && process.platform !== 'win32') process.kill(process.pid, 'SIGINT')
        return { type: 'move', unitId: 'one', target: { x: 100, y: 50 } }
      }
      onEnd() {
        mark('end')
        if (process.env.CASE === 'cleanup') throw Error('cleanup-failed')
      }
    }
  `,
  );
  // Preload the host only. Every poll sees the same sample, so a skipped
  // first frame or a swallowed worker error cannot hide behind a second tick.
  writeFileSync(
    mock,
    `
    const fs = require('node:fs')
    const fault = process.env.CASE
    const { openSync, writeFileSync, closeSync } = fs
    let file
    let arbitrated = false
    fs.openSync = (...args) => {
      const fd = openSync(...args)
      if (args[1] === 'wx') file = fd
      return fd
    }
    fs.writeFileSync = (fd, text, ...args) => {
      if (fd === file) {
        const kind = JSON.parse(text).type ?? 'snapshot'
        if (kind === fault) throw Error('ENOSPC')
        if (kind === 'arbitration') arbitrated = true
      }
      return writeFileSync(fd, text, ...args)
    }
    fs.closeSync = fd => {
      closeSync(fd)
      if (fd === file && fault === 'close') throw Error('ENOSPC')
    }
    const matchId = '3a091702-f334-4d24-b418-1661ef700176'
    const leaseId = '8a661431-ccc1-4a4d-80d8-7fa303b5cdfb'
    let mapRequested = false
    globalThis.fetch = async (url, options) => {
      const path = new URL(url).pathname
      if (path === '/v1/events') return new Response(null, { status: 404 })
      if (path === '/sound') return Response.json({state: 'unavailable', reason: 'audio_not_ready'})
      if (path === '/v1/status') {
        if (arbitrated) {
          if (fault === 'match_end') return Response.json({ source: 'demo', gamePhase: 'menu' })
          setImmediate(() => process.emit('SIGINT'))
        }
        return Response.json({source: 'demo', gamePhase: 'in_match', matchId, snapshotState: mapRequested ? 'fresh' : 'pending'})
      }
      if (path === '/v1/control') {
        const request = JSON.parse(options.body)
        if (fault === 'busy' && request.action === 'acquire') return Response.json({reason: 'control_busy', conflictId: 'de970a50-56ae-4ec0-9d3c-2aea600ff7ca'}, {status: 409})
        if (request.action === 'release') return new Response(null, { status: 204 })
        return Response.json({matchId, leaseId})
      }
      if (path === '/v1/map') {
        mapRequested = true
        return Response.json({matchId, terrain: ${JSON.stringify(flatTerrain(400, 100))}})
      }
      // Let the independent map request finish before the first available snapshot.
      if (path === '/v1/snapshot' && !mapRequested) return Response.json({reason: 'waiting_for_sample'}, {status: 503})
      if (path === '/v1/snapshot') return Response.json({
        matchId, freshness: 'fresh', sequence: 1, capturedAt: new Date().toISOString(),
        player: {id: 1, credits: 1000}, unitCount: 1, buildings: [],
        units: [{typeId: 'Peacekeeper', position: {x: 1, y: 1}, control: {instanceId: 'one', stance: 'guard'}}]
      })
      if (path === '/v1/unit-command') {
        if (new Headers(options.headers).get('X-RA3-Control') !== leaseId) throw Error('missing control lease')
        fs.appendFileSync('trail', 'sent\\n')
        return Response.json({status: 'applied', sequence: 2})
      }
      throw Error('unexpected request ' + path)
    }
  `,
  );
  const run = (fault: string, ...args: string[]) => {
    rmSync(resolve(dir, 'trail'), { force: true });
    return promisify(execFile)(
      process.execPath,
      ['-r', mock, resolve(__dirname, 'cli.cjs'), entry, '--record', fault + '.jsonl', ...args],
      { cwd: dir, env: { ...process.env, CASE: fault }, timeout: 6000 },
    );
  };
  const trail = () => readFileSync(resolve(dir, 'trail'), 'utf8');
  await run('control', '--control');
  assert.equal(trail(), 'control/1\nsent\nend\n');
  const [input, decision] = readFileSync(resolve(dir, 'control.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  assert.deepEqual(input.catalogVersion, catalogVersion);
  assert.equal(decision.type, 'arbitration');
  assert.ok(!('botCatalogHash' in decision)); // This API v2 script does not embed a version.
  await assert.rejects(run('busy', '--control'), { code: 1, stderr: /control_busy/ });
  assert.equal(readFileSync(resolve(dir, 'busy.jsonl'), 'utf8'), '');
  await assert.rejects(run('throw', '--control'), { code: 1, stdout: /first-step-failed/ });
  await assert.rejects(run('cleanup'), { code: 1, stderr: /cleanup-failed/ });
  for (const fault of ['snapshot', 'arbitration', 'match_end', 'close']) {
    const flags = fault === 'arbitration' ? ['--control'] : [];
    await assert.rejects(run(fault, ...flags), { code: 1, stderr: /录制文件不完整.*ENOSPC/ });
    if (fault !== 'snapshot') {
      assert.match(trail(), /end\n$/);
      assert.doesNotMatch(trail(), /sent/);
    }
  }
});

test('compress recordings without overwriting files and replay the same input under a decoded size limit', async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-compress-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = resolve(dir, '录制.jsonl');
  const cli = (...args: string[]) => promisify(execFile)(process.execPath, [resolve(__dirname, 'cli.cjs'), ...args]);
  const step = {
    snapshot: { matchId: 'test', sequence: 1, observedUnits: [], buildings: [], label: '维和步兵'.repeat(17000) },
    results: [],
  };
  const end = { type: 'match_end', matchId: 'test', reason: 'left_match', results: [] };
  const bytes = Buffer.from(
    [step, { type: 'discarded', matchId: 'test', sequence: 1, reason: 'paused' }, end]
      .map(row => JSON.stringify(row))
      .join('\r\n'),
  );
  writeFileSync(file, bytes);
  await cli('--compress', file);
  const compressed = file + '.br';
  const packed = readFileSync(compressed);
  assert.ok(packed.length < bytes.length);
  assert.deepEqual(brotliDecompressSync(packed), bytes);
  assert.deepEqual(readFileSync(file), bytes);
  await assert.rejects(cli('--compress', file, '--replace'), /EEXIST/);
  assert.deepEqual(readFileSync(file), bytes);
  assert.deepEqual(readFileSync(compressed), packed);
  assert.equal(readdirSync(dir).length, 2);
  await assert.rejects(cli('--compress', compressed), /未压缩/);
  await assert.rejects(cli('--compress', file, '--control'), /用法/);
  await assert.rejects(cli('--replace'), /用法/);

  const snapshots: unknown[] = [];
  for (const path of [file, compressed]) {
    await replay(undefined, path, (_, input) => snapshots.push(input), undefined, bytes.length);
  }
  assert.deepEqual(snapshots, [step.snapshot, step.snapshot]);
  await assert.rejects(
    replay(undefined, compressed, () => {}, undefined, bytes.length - 1),
    /过大/,
  );
  writeFileSync(compressed, packed.subarray(0, -1));
  await assert.rejects(
    replay(undefined, compressed, () => {}),
    /损坏|不完整/,
  );
  writeFileSync(compressed, Buffer.concat([packed, packed]));
  await assert.rejects(
    replay(undefined, compressed, () => {}),
    /多余|损坏/,
  );
  rmSync(compressed);
  await cli('--compress', file, '--replace');
  assert.deepEqual(readdirSync(dir), ['录制.jsonl.br']);
  assert.deepEqual(brotliDecompressSync(readFileSync(compressed)), bytes);
});

test('recalculation checks host and bundled Bot catalogs independently, while viewing and legacy replay stay available', async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-catalog-replay-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = resolve(dir, 'recording.jsonl');
  const entry = resolve(dir, 'bot.cjs');
  const hash = 'a'.repeat(64);
  writeFileSync(
    entry,
    `module.exports = class {
    static apiVersion = 2;
    static catalogVersion = { contentHash: '${hash}' };
    onStep() {}
  }`,
  );
  const { agent, steps } = setup();
  await setImmediate();
  agent.close();
  const [input, arbitration] = recorded(steps[0]);
  const save = (version?: typeof catalogVersion, botCatalogHash?: string) => {
    const rows = [
      { ...input, catalogVersion: version },
      { ...arbitration, botCatalogHash },
    ];
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n'));
  };
  const review = (script?: string) => replay(script, file, () => {});
  save();
  await review(entry);
  save(catalogVersion, hash);
  await review(entry);
  save({ ...catalogVersion, contentHash: 'b'.repeat(64) }, hash);
  await assert.rejects(review(entry), /第 1 行.*宿主的游戏数据/);
  await review();
  save(catalogVersion, 'c'.repeat(64));
  await assert.rejects(review(entry), /第 2 行.*机器人的游戏数据/);
  await review();
  writeFileSync(entry, 'module.exports = class { static apiVersion = 2; onStep() {} }');
  await review(entry);
});

test('CLI can replay with an archived host catalog and keeps data overrides out of live sessions', async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-catalog-archive-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const entry = resolve(dir, 'old-bot.cjs');
  const file = resolve(dir, 'old.jsonl');
  const archived = resolve(dir, '历史目录.catalog.json');
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [resolve(__dirname, 'cli.cjs'), ...args]);
  const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
  const { stdout } = await run('--export-catalog', archived);
  const pack = JSON.parse(readFileSync(archived, 'utf8'));
  assert.deepEqual(pack.version, catalogVersion);
  assert.equal(stdout.trim(), digest(pack.data));
  await assert.rejects(run('--export-catalog', archived), /EEXIST/);
  await assert.rejects(run(entry, '--control', '--catalog', archived), /仅用于 --replay/);
  writeFileSync(entry, botBanner + 'module.exports = class { static apiVersion = 2; onStep() {} }');
  const { agent, steps } = setup();
  await setImmediate();
  agent.close();
  const [input, arbitration] = recorded(steps[0]);
  pack.data.objects[0].cost += 1;
  pack.version.contentHash = digest(pack.data);
  writeFileSync(
    file,
    [JSON.stringify({ ...input, catalogVersion: pack.version }), JSON.stringify(arbitration)].join('\n'),
  );
  writeFileSync(archived, JSON.stringify(pack));
  const review = () => run(entry, '--replay', file, '--catalog', archived);
  await assert.rejects(run(entry, '--replay', file), /宿主的游戏数据/);
  assert.equal(JSON.parse((await review()).stdout).matchesRecording, true);
  pack.data.objects[0].cost += 1;
  writeFileSync(archived, JSON.stringify(pack));
  await assert.rejects(review(), /摘要不一致/);
  pack.data.objects[0].kind = 'unknown_type';
  pack.version.contentHash = digest(pack.data);
  writeFileSync(archived, JSON.stringify(pack));
  await assert.rejects(review(), /SDK 类型不兼容/);
});

test('replay awaits explicit ends, interruptions, explicit switches and EOF, and reports cleanup errors', async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-replay-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const entry = resolve(dir, 'bot.cjs');
  const file = resolve(dir, 'input.jsonl');
  const trail = resolve(dir, 'trail.txt');
  writeFileSync(
    entry,
    `
    const mark = line => require('node:fs').appendFileSync('trail.txt', line + '\\n');
    module.exports = class {
      static apiVersion = 2
      onStart({matchId}) { this.id = matchId; mark(matchId + '/start') }
      onStep() {}
      onGameEnd({reason}) {
        if (this.id === 'fail') throw Error('game-end-error')
        mark(this.id + '/' + reason)
      }
      async onEnd() {
        if (this.id === 'timeout') await new Promise(() => {})
        if (this.id === 'broken') throw Error('cleanup-error')
        await new Promise(done => setTimeout(done, 80))
        mark(this.id + '/end')
      }
    }
  `,
  );
  const { agent, steps } = setup();
  await setImmediate();
  agent.close();
  const step = (matchId: string) => ({ snapshot: { ...steps[0].snapshot, matchId }, results: [] });
  const end = (matchId: string) => ({ type: 'match_end', matchId, results: [], reason: 'left_match' });
  const interrupted = (matchId: string) => ({ type: 'match_interrupted', matchId, results: [], reason: 'unknown' });
  const run = (...rows: unknown[]) => {
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n'));
    return replay(entry, file, () => {}, dir);
  };
  const frame = (matchId: string) => recorded(step(matchId));
  await assert.rejects(run(step('a')), /缺少仲裁/);
  await assert.rejects(run(...frame('a'), step('b')), /切局前缺少对局边界/);
  await assert.rejects(run(...frame('a'), { ...end('a'), reason: undefined }), /无效的退局/);
  await assert.rejects(run(...frame('a'), { ...interrupted('a'), reason: 'left_match' }), /无效的退局/);
  writeFileSync(trail, '');
  await run(
    ...frame('a'),
    end('a'),
    ...frame('b'),
    interrupted('b'),
    ...frame('c'),
    { ...end('c'), reason: 'match_changed' },
    ...frame('d'),
  );
  assert.deepEqual(readFileSync(trail, 'utf8').trim().split('\n'), [
    'a/start',
    'a/left_match',
    'a/end',
    'b/start',
    'b/end',
    'c/start',
    'c/match_changed',
    'c/end',
    'd/start',
    'd/end',
  ]);
  await assert.rejects(run(...frame('fail'), end('fail'), ...frame('next')), /第 3 行.*对局 fail.*game-end-error/);
  assert.doesNotMatch(readFileSync(trail, 'utf8'), /next/);
  await assert.rejects(run(...frame('broken')), /第 2 行.*对局 broken.*cleanup-error/);
  await assert.rejects(run(step('broken'), null), /第 2 行.*无效的回放记录/);
  await assert.rejects(run(...frame('timeout'), interrupted('timeout')), /第 3 行.*对局 timeout.*清理超时/);
});

test('only leaving or switching a match emits a recorded end, never disconnect or host shutdown', async () => {
  for (const reason of ['leave', 'switch', 'stop', 'reload']) {
    const calls: boolean[] = [];
    const records: string[] = [];
    const createBot = () =>
      new BotManager(
        'end',
        {
          async step() {
            return { type: 'decision', actions: [], logs: [], elapsedMs: 0 };
          },
          end(_results, ended) {
            calls.push(!!ended);
          },
        },
        value =>
          records.push(
            'type' in value ? (value.type === 'match_end' ? String(value.reason) : value.type) : value.snapshot.matchId,
          ),
      );
    const agent = new AgentRuntime(
      createBot,
      async () => ({ kind: 'submitted' }),
      () => {},
    );
    agent.receive(frame(1));
    await setImmediate();
    agent.receive({ world: null, matchId: null, reason: 'disconnected' });
    assert.equal(calls.length, 0);
    if (reason === 'switch') agent.receive(frame(1, 'b'));
    else if (reason === 'reload') agent.selectBot(createBot, frame(2));
    else if (reason === 'leave') agent.receive({ world: null, matchId: null, reason: 'not_in_match' });
    else agent.close();
    const ended = reason === 'leave' || reason === 'switch';
    assert.deepEqual(calls, [ended]);
    assert.deepEqual(
      records,
      ended ? ['a', 'arbitration', reason === 'switch' ? 'match_changed' : 'left_match'] : ['a', 'arbitration'],
    );
    await setImmediate();
    agent.close();
  }
});

test('an unverified match loss clears the session without fabricating a game end', async () => {
  for (const gamePhase of ['waiting_for_game', 'unknown', 'loading', 'in_match', 'menu'] as const) {
    const calls: boolean[] = [];
    const records: string[] = [];
    const inputs: Step[] = [];
    const createBot = () =>
      new BotManager(
        'boundary',
        {
          async step(input) {
            inputs.push(input);
            return { type: 'decision', actions: [], logs: [], elapsedMs: 0 };
          },
          end(_results, ended) {
            calls.push(!!ended);
          },
        },
        row => {
          if ('type' in row && (row.type === 'match_interrupted' || row.type === 'match_end')) {
            records.push(row.type + '/' + row.reason);
          }
        },
      );
    const agent = new AgentRuntime(
      createBot,
      () => undefined,
      () => {},
    );
    agent.receive(frame(1));
    await setImmediate();
    agent.takeOver('a', 'one');
    agent.receive({ world: null, matchId: 'a', reason: 'stale' });
    assert.deepEqual(calls, []);
    const lost = readFrame(
      {
        connection: 'connected',
        status: {
          source: 'native',
          gameBuild: null,
          buildSupport: 'unknown',
          matchId: null,
          gamePhase,
          snapshotState: 'pending',
        },
        snapshot: null,
        snapshotReason: null,
        sound: null,
      },
      1000,
      true,
    );
    agent.receive(lost);
    agent.receive(lost);
    assert.equal(agent.status.mode, 'paused');
    assert.equal(agent.squadMembership, null);
    const leftMatch = gamePhase === 'menu' || gamePhase === 'loading';
    assert.deepEqual(calls, [leftMatch]);
    assert.deepEqual(records, [
      leftMatch
        ? 'match_end/left_match'
        : 'match_interrupted/' + (gamePhase === 'in_match' ? 'missing_match_id' : gamePhase),
    ]);
    agent.receive(frame(1, 'b'));
    await setImmediate();
    assert.equal(agent.status.mode, 'observe');
    assert.equal(inputs[1].snapshot.units[0].available, true);
    assert.equal(inputs[1].snapshot.manualUnits, undefined);
    agent.close();
  }
});

test('native post-match loading ends the worker once and the next match starts clean', async () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-post-match-'));
  const entry = resolve(dir, 'bot.cjs'),
    trail = resolve(dir, 'hooks.txt');
  writeFileSync(trail, '');
  writeFileSync(
    entry,
    `
    const log = line => require('node:fs').appendFileSync(${JSON.stringify(trail)}, line + '\\n')
    module.exports = class {
      static apiVersion = 2
      n = 0
      onStart({ matchId }) { this.id = matchId }
      onStep(frame) { log([this.id, ++this.n, frame.units[0].available].join('/')) }
      onGameEnd(e) { log([e.matchId, e.reason, e.result].join('/')) }
      onEnd() { log(this.id + '/cleanup') }
    }`,
  );
  const boundaries: string[] = [];
  const createBot = scriptBotFactory(entry, row => {
    if ('type' in row && row.type === 'match_end') boundaries.push(row.matchId);
  });
  let ready!: () => void;
  const agent = new AgentRuntime(
    createBot,
    () => undefined,
    status => {
      if (status.bot?.trace || status.bot?.error) ready();
    },
  );
  const observe = async (id: string) => {
    const accepted = new Promise<void>(resolve => {
      ready = resolve;
    });
    agent.receive(frame(1, id));
    await accepted;
    assert.equal(agent.status.bot?.error, undefined);
  };
  try {
    await observe('a');
    agent.takeOver('a', 'one');
    const loading = readFrame(
      {
        connection: 'connected',
        status: {
          source: 'native',
          gameBuild: null,
          buildSupport: 'supported',
          matchId: null,
          gamePhase: 'loading',
          snapshotState: 'pending',
        },
        snapshot: null,
        sound: null,
        snapshotReason: null,
      },
      1000,
      true,
    );
    agent.receive(loading);
    agent.receive(loading);
    assert.equal(agent.squadMembership, null);
    await observe('b');
    assert.equal(agent.status.mode, 'observe');
    agent.close();
    assert.deepEqual(boundaries, ['a']);
    const deadline = Date.now() + 2000;
    while (readFileSync(trail, 'utf8').split('cleanup').length < 3 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const lines = readFileSync(trail, 'utf8').trim().split('\n');
    assert.deepEqual(
      lines.filter(line => line.startsWith('a/')),
      ['a/1/true', 'a/left_match/unknown', 'a/cleanup'],
    );
    assert.deepEqual(
      lines.filter(line => line.startsWith('b/')),
      ['b/1/true', 'b/cleanup'],
    );
  } finally {
    agent.close();
    rmSync(dir, { recursive: true });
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
  sample.world = {
    ...sample.world,
    production: {
      ...production,
      producers: new Map([['yard', { ...producer, queue: ['javelin'] }]]),
    },
  };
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
  assert.deepEqual(await behaviors.onStep(snapshot), [
    train,
    { type: 'set_stance', stance: 'hold_ground', unitId: 'one' },
  ]);
  assert.equal(await production.onStep({ ...snapshot, economy: { ...snapshot.economy, credits: 799 } }), undefined);
  assert.equal(
    await production.onStep({
      ...snapshot,
      producers: snapshot.producers.map(p => ({ ...p, queue: ['javelin'] })),
    }),
    undefined,
  );
  const coast = flatTerrain(200, 100);
  coast.elevations[1] = -10;
  assert.deepEqual(nextStep({ x: 0, y: 0 }, { x: 200, y: 0 }, coast), {
    state: 'move',
    target: { x: 0, y: 100 },
  });
  coast.elevations[1] = 10;
  assert.deepEqual(nextStep({ x: 0, y: 0 }, { x: 200, y: 0 }, coast), {
    state: 'move',
    target: { x: 100, y: 0 },
  });
});

test('opening waits for the selected yard to be ready and stops after placement', async () => {
  const { agent, steps } = setup();
  await setImmediate();
  agent.close();
  const { snapshot } = steps[0];
  const plan = { kind: 'barracks', position: { x: 150, y: 200, z: 0 } } as const;
  // @ts-expect-error every build step now has a stable ID
  assert.throws(() => opening([plan]), /无效的建造步骤/);
  const behavior = opening([{ id: 'first', ...plan }]);
  const yard = { id: 'base', available: true, costs: { barracks: 500 }, queue: [] };
  const world = {
    ...snapshot,
    constructionComplete: true,
    yards: [yard],
    capabilities: { ...snapshot.capabilities, canBuild: true },
  };
  assert.deepEqual(await behavior.onStep(world), { type: 'build', buildingId: 'base', ...plan });
  const queue = [{ kind: plan.kind, ready: false }];
  assert.equal(await behavior.onStep({ ...world, sequence: 2, yards: [{ ...yard, queue }] }), undefined);
  queue[0].ready = true;
  assert.deepEqual(await behavior.onStep({ ...world, sequence: 3, yards: [{ ...yard, queue }] }), {
    type: 'place',
    buildingId: 'base',
    ...plan,
  });
  assert.equal(await behavior.onStep({ ...world, sequence: 4, structures: [plan] }), undefined);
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
  const agent = new AgentRuntime(
    undefined,
    async intent => {
      sent.push(intent);
      return { kind: 'submitted' };
    },
    () => {},
    Date.now,
    (_intent, update) => observed.push(update.state),
  );
  function bot(name: string) {
    return () =>
      new BotManager(name, {
        step(input) {
          inputs.push(input);
          return new Promise<Decision>(resolve =>
            decisions.push(actions =>
              resolve({
                type: 'decision',
                actions,
                elapsedMs: 1,
                logs: [],
              }),
            ),
          );
        },
        end() {
          ended.push(name);
        },
      });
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

test(
  'manual play never issues orders and SDK workers inherit takeovers only in the same match',
  { timeout: 10000 },
  async t => {
    const orders: Intent[] = [];
    const inputs: Step[] = [];
    const cleanup: Promise<void>[] = [];
    const events = new EventEmitter();
    const sentryBot = scriptBotFactory(
      resolve('examples/sentry-bot/dist/bot.cjs'),
      row => {
        if ('snapshot' in row) inputs.push(row);
      },
      { name: 'sentry', cwd: process.cwd(), onCleanup: done => cleanup.push(done) },
    );
    const agent = new AgentRuntime(
      undefined,
      async intent => {
        orders.push(intent);
        return { kind: 'submitted' };
      },
      status => {
        if (status.bot?.trace || status.bot?.error) events.emit('decision');
      },
    );
    t.after(async () => {
      agent.close();
      await Promise.all(cleanup);
    });
    async function decide(run: () => void) {
      const done = once(events, 'decision');
      run();
      await done;
      assert.equal(agent.status.bot?.error, undefined);
      return inputs.at(-1)!.snapshot;
    }

    agent.receive(frame(1), true);
    assert.equal(agent.status.canObserve, true);
    assert.equal(agent.status.canControl, false);
    assert.equal(agent.setMode('control', 'a').mode, 'paused');
    assert.equal(agent.setMode('observe', 'a').mode, 'paused');
    agent.takeOver('a', 'one');
    agent.takeOverProduction('a', 'yard');
    const preview = await decide(() => agent.selectBot(sentryBot, frame(1)));
    assert.deepEqual(preview.manualUnits, ['one']);
    assert.equal(preview.producers[0].available, false);
    agent.setMode('control', 'a');
    await decide(() => agent.receive(frame(2)));
    agent.setMode('paused', null);
    const resumed = await decide(() => agent.setMode('control', 'a'));
    assert.equal(resumed.units[0].available, false);
    assert.equal(orders.length, 0);

    agent.selectBot(undefined, frame(3));
    agent.receive(frame(4), true);
    assert.equal(agent.status.mode, 'paused');
    assert.equal(agent.status.bot, undefined);
    assert.deepEqual(agent.squadMembership?.squads, []);
    assert.equal(inputs.length, 3);
    const restarted = await decide(() => agent.selectBot(sentryBot, frame(4)));
    assert.equal(restarted.units[0].available, false);
    assert.equal(restarted.producers[0].available, false);
    agent.returnControl('a', 'one');
    agent.setMode('control', 'a');
    await decide(() => agent.receive(frame(5)));
    assert.deepEqual(
      orders.map(i => i.action),
      [{ type: 'set_stance', stance: 'hold_ground' }],
    );
    const fresh = await decide(() => agent.receive(frame(1, 'b')));
    assert.equal(fresh.mode, 'observe');
    assert.equal(fresh.producers[0].available, true);
    assert.equal(fresh.units[0].available, true);
    assert.equal(orders.length, 1);
  },
);

test('SDK move observed before its receipt is confirmed once, late feedback cannot enter the next match', async t => {
  const receipts: ((value: { kind: 'submitted'; sequence: number }) => void)[] = [];
  const states: string[] = [];
  const agent = new AgentRuntime(
    () =>
      new BotManager('move', {
        async step({ snapshot }) {
          const order = snapshot.sequence === 4 ? { ...move, target: { x: 300, y: 50 } } : move;
          return { type: 'decision', actions: [order], elapsedMs: 0, logs: [] };
        },
        end() {},
      }),
    () => new Promise(resolve => receipts.push(resolve)),
    () => {},
    Date.now,
    (_, update) => states.push(update.state),
  );
  t.after(() => agent.close());
  agent.receive(frame(1), true);
  await setImmediate();
  const moved = frame(2);
  moved.world = {
    ...moved.world,
    soldiers: new Map([['one', { ...moved.world.soldiers.get('one')!, position: { x: 100, y: 0 } }]]),
  };
  agent.receive(moved);
  await setImmediate();
  agent.receive(frame(3));
  await setImmediate();
  assert.deepEqual(states, ['sending']);
  receipts[0]({ kind: 'submitted', sequence: 2 });
  await setImmediate();
  assert.deepEqual(states, ['sending', 'submitted', 'confirmed']);
  assert.deepEqual(
    agent.status.bot?.feedback?.map(r => r.status),
    ['submitted', 'confirmed'],
  );
  agent.receive(frame(4));
  await setImmediate();
  agent.receive({ matchId: 'a', world: null, reason: 'stale' });
  assert.equal(agent.status.canControl, false);
  assert.equal(agent.status.bot?.trace, undefined);
  agent.receive(frame(1, 'b'));
  receipts[1]({ kind: 'submitted', sequence: 5 });
  await setImmediate();
  assert.deepEqual(states, ['sending', 'submitted', 'confirmed', 'sending']);
  assert.equal(agent.status.bot?.feedback, undefined);
  assert.equal(agent.setMode('control', 'a').mode, 'observe');
});

// Feed real SDK behaviors through host arbitration and feedback with deterministic frames.
function hostBehavior(behavior: Behavior, initial?: ReadyFrame) {
  const { agent, steps, finish, sent } = setup('submitted', true, initial);
  let processed = 0;
  async function advance(next?: ReadyFrame) {
    if (next) agent.receive(next);
    await setImmediate();
    assert.equal(steps.length, ++processed);
    const step = steps.at(-1)!;
    for (const result of step.results) await behavior.onCommandResult?.(result);
    const output = await behavior.onStep(step.snapshot);
    finish.at(-1)!(output ? ('type' in output ? [output] : [...output]) : []);
    await setImmediate();
    return step;
  }
  return { agent, advance, sent };
}

test('SDK training waits for its own producer while sentry orders use the unit lane', async t => {
  const { agent, advance, sent } = hostBehavior(compose(autoReinforcement({ peacekeeper: 1, javelin: 1 }), sentry()));
  t.after(() => agent.close());
  await advance();
  assert.deepEqual(
    sent.map(i => i.action.type),
    ['train'],
  );
  const next = frame(2);
  const production = next.world.production!;
  const yard = production.producers.get('yard')!;
  next.world = {
    ...next.world,
    production: {
      ...production,
      producers: new Map([
        ['yard', yard],
        ['other', { ...yard, id: 'other', queue: ['javelin'] }],
      ]),
    },
  };
  const pending = await advance(next);
  assert.equal(pending.snapshot.economy.inFlight?.cost, 300);
  assert.ok(pending.snapshot.producers.every(p => !p.available));
  assert.deepEqual(
    sent.map(i => i.action.type),
    ['train', 'set_stance'],
  );
  const current = frame(3);
  current.world = {
    ...current.world,
    production: { ...production, producers: new Map([['yard', { ...yard, queue: ['javelin'] }]]) },
  };
  const confirmed = await advance(current);
  assert.equal(confirmed.snapshot.economy.inFlight, undefined);
  assert.deepEqual(
    confirmed.results.filter(r => r.status === 'confirmed').map(r => r.action.type),
    ['train'],
  );
  assert.equal(sent.length, 2);
});

test('SDK opening checks the yard, ready queue and observed building at the requested site', async t => {
  const position = { x: 300, y: 200, z: 0 };
  const plan = opening([{ id: 'power', kind: 'power_plant', position, yardId: 'base' }]);
  const { agent, advance, sent } = hostBehavior(plan);
  t.after(() => agent.close());
  await advance();
  function sample(sequence: number, ready?: boolean, x?: number, complete = true) {
    const current = frame(sequence);
    current.canBuild = true;
    const kind = 'power_plant' as const;
    const yard = {
      id: 'base',
      position: { x: 0, y: 0, z: 0 },
      costs: new Map([[kind, 800]]),
      queue: ready === undefined ? [] : [{ kind, ready }],
    };
    current.world = {
      ...current.world,
      construction: {
        complete,
        owned: x === undefined ? [] : [{ kind, position: { ...position, x } }],
        yards: new Map([
          ['other', { ...yard, id: 'other', queue: [{ kind, ready: true }] }],
          ['base', yard],
        ]),
      },
    };
    return current;
  }
  await advance(sample(2));
  await advance(sample(3));
  assert.deepEqual(
    sent.map(order => order.action.type),
    ['build'],
  );
  const building = await advance(sample(4, false));
  assert.equal(building.results.at(-1)?.status, 'confirmed');
  assert.equal(plan.status.state, 'building');
  await advance(sample(5, true));
  assert.ok(sent.every(order => 'buildingId' in order && order.buildingId === 'base'));
  assert.deepEqual(
    sent.map(order => order.action.type),
    ['build', 'place'],
  );
  await advance(sample(6, undefined, 400));
  await advance(sample(7, undefined, 300, false));
  assert.equal(agent.status.bot?.feedback?.at(-1)?.status, 'submitted');
  const placed = await advance(sample(8, undefined, 300));
  assert.equal(placed.results.at(-1)?.status, 'confirmed');
  assert.equal(plan.status.state, 'complete');
  assert.equal(sent.length, 2);
});

test('taking over the SDK scout leaves sentries available and survives a pause', async t => {
  function patrol(sequence: number, x = 0) {
    const current = frame(sequence);
    current.world = {
      ...current.world,
      soldiers: new Map([
        ['guard', { id: 'guard', kind: 'peacekeeper', stance: 'guard', position: { x: 10, y: 0 } }],
        ['dog', { id: 'dog', kind: 'attack_dog', position: { x, y: 0 } }],
      ]),
    };
    return current;
  }
  const { agent, advance, sent } = hostBehavior(compose(scout([{ x: 400, y: 0 }]), sentry()), patrol(1));
  t.after(() => agent.close());
  await advance();
  assert.deepEqual(sent[0].action, { type: 'move', target: { x: 400, y: 0 } });
  agent.takeOver('a', 'dog');
  agent.setMode('paused', 'a');
  agent.receive(patrol(2, 100));
  agent.setMode('control', 'a');
  const resumed = await advance();
  assert.deepEqual(resumed.snapshot.manualUnits, ['dog']);
  assert.deepEqual(
    resumed.snapshot.units.filter(u => !u.available).map(u => u.id),
    ['dog'],
  );
  assert.deepEqual(
    sent.map(i => 'unitId' in i && i.unitId),
    ['dog', 'guard'],
  );
  assert.equal(sent[1].action.type, 'set_stance');
});
