import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { autoReinforcement, compose, nextStep, opening, sentry } from '../../sdk/src';
import { configureAgent } from '../../runtime/src';
import { BridgeClient } from '../../runtime/src/bridge-client';
import type { SoundSettings, SoundStatus } from '../../runtime/src/feed';
import { readFrame } from '../../runtime/src/adapters/bridge-adapter';
import type { Intent, ReadyFrame, StrategyProfile } from '../../runtime/src/core/contracts';
import { BotManager, externalProfile } from '../../runtime/src/bot/manager';
import { BotProcess } from '../../runtime/src/bot/process';
import { Recorder } from '../../runtime/src/bot/recorder';
import { replay } from '../../runtime/src/bot/replay';
import type { Decision, Step } from '../../runtime/src/bot/protocol';
import type { Action } from '../../sdk/src';

test('bot sound waits for audio, respects cancellation and only enables once per request', async t => {
  let sound: SoundStatus = { state: 'unavailable', reason: 'waiting_for_game' };
  const writes: SoundSettings[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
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
      visibleEnemies: [],
      soldiers: new Map([['one', { id: 'one', kind: 'peacekeeper', position: { x: 0, y: 0 }, stance: 'guard' }]]),
      production: {
        credits: 1000,
        remainingQueueCost: 0,
        complete: true,
        infantry: { peacekeeper: 1, javelin: 0 },
        producers: new Map([['yard', { id: 'yard', options: new Map([['javelin', 300]]), queue: [] }]]),
      },
    },
  };
}

const move: Action = { type: 'move', unitId: 'one', direction: 'right' };
const train: Action = { type: 'train', buildingId: 'yard', kind: 'javelin' };

function setup(outcome: 'submitted' | 'unknown' = 'submitted', autoControl = false) {
  const steps: Step[] = [];
  const sent: Intent[] = [];
  const finish: ((actions: Action[]) => void)[] = [];
  const profile: StrategyProfile = {
    id: 'test',
    version: 1,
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
  const agent = configureAgent([profile], profile.id)(
    async intent => {
      sent.push(intent);
      return { kind: outcome };
    },
    () => {},
  );
  agent.receive(frame(1), autoControl);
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
  const profile: StrategyProfile = {
    id: 'teams',
    version: 1,
    create() {
      const manager = new BotManager('teams', {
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
      return { managers: [manager], bot: manager.status };
    },
  };
  const agent = configureAgent([profile], profile.id)(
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
      source: 'demo',
      navigationGrid: { originX: 0, originY: 0, rows: ['....'] },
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
        navigationGrid: { originX: 0, originY: 0, rows: ['...'] },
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
    assert.deepEqual((await tick(3, 95, 50)).actions, [{ type: 'hold_ground', unitId: 'one' }]);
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
  assert.equal(readFileSync(next, 'utf8'), JSON.stringify(steps[0]) + '\n');
});

test('live CLI handles first-frame control, group interruption and recording failures with a real worker', async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-live-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const entry = resolve(dir, 'bot.cjs');
  const mock = resolve(dir, 'bridge.cjs');
  writeFileSync(
    entry,
    `
    const mark = line => require('node:fs').appendFileSync('trail', line + '\\n')
    module.exports = class {
      static apiVersion = 1
      onStep(frame) {
        mark(frame.mode + '/' + frame.sequence)
        if (process.env.CASE === 'throw') throw Error('first-step-failed')
        if (process.env.CASE === 'control' && process.platform !== 'win32') process.kill(process.pid, 'SIGINT')
        return { type: 'move', unitId: 'one', direction: 'right' }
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
    globalThis.fetch = async (url, options) => {
      const path = new URL(url).pathname
      if (path === '/sound') return Response.json({state: 'unavailable', reason: 'audio_not_ready'})
      if (path === '/v1/status') {
        if (arbitrated) {
          if (fault === 'match_end') return Response.json({ source: 'demo', gamePhase: 'menu' })
          setImmediate(() => process.emit('SIGINT'))
        }
        return Response.json({source: 'demo', gamePhase: 'in_match', matchId, snapshotState: 'fresh'})
      }
      if (path === '/v1/control') {
        const request = JSON.parse(options.body)
        if (fault === 'busy' && request.action === 'acquire') return Response.json({reason: 'control_busy', conflictId: 'conflict'}, {status: 409})
        if (request.action === 'release') return new Response(null, { status: 204 })
        return Response.json({matchId, leaseId})
      }
      if (path === '/v1/snapshot') return Response.json({
        matchId, freshness: 'fresh', sequence: 1, capturedAt: new Date().toISOString(),
        player: {id: 1, credits: 1000}, unitCount: 1, buildings: [],
        units: [{typeId: 'Peacekeeper', position: {x: 1, y: 1}, control: {instanceId: 'one', stance: 'guard'}}]
      })
      if (path === '/v1/unit-command') {
        if (new Headers(options.headers).get('X-RA3-Control') !== leaseId) throw Error('missing control lease')
        fs.appendFileSync('trail', 'sent\\n')
        return Response.json({sequence: 1})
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

test('convert old recordings without overwriting files and replay the same input under a decoded size limit', async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-compress-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = resolve(dir, '旧录制.jsonl');
  const cli = (...args: string[]) => promisify(execFile)(process.execPath, [resolve(__dirname, 'cli.cjs'), ...args]);
  const step = { snapshot: { matchId: 'test', sequence: 1, label: '维和步兵'.repeat(17000) }, results: [] };
  const end = { type: 'match_end', matchId: 'test', results: [] };
  const bytes = Buffer.from([step, end].map(row => JSON.stringify(row)).join('\r\n'));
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
  assert.deepEqual(readdirSync(dir), ['旧录制.jsonl.br']);
  assert.deepEqual(brotliDecompressSync(readFileSync(compressed)), bytes);
});

test('replay awaits explicit ends, interruptions, implicit switches and EOF, and reports cleanup errors', async t => {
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
      static apiVersion = 1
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
  await run(step('a'), end('a'), step('b'), interrupted('b'), step('c'), step('d'));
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
  await assert.rejects(run(step('fail'), end('fail'), step('next')), /第 2 行.*对局 fail.*game-end-error/);
  assert.doesNotMatch(readFileSync(trail, 'utf8'), /next/);
  await assert.rejects(run(step('broken')), /第 1 行.*对局 broken.*cleanup-error/);
  await assert.rejects(run(step('broken'), null), /第 2 行.*无效的回放记录/);
  await assert.rejects(run(step('timeout'), interrupted('timeout')), /第 2 行.*对局 timeout.*清理超时/);
});

test('only leaving or switching a match emits a recorded end, never disconnect or host shutdown', async () => {
  for (const reason of ['leave', 'switch', 'stop', 'reload']) {
    const calls: boolean[] = [];
    const records: string[] = [];
    const profile: StrategyProfile = {
      id: 'end',
      version: 1,
      create() {
        const manager = new BotManager(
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
              'type' in value
                ? value.type === 'match_end'
                  ? String(value.reason)
                  : value.type
                : value.snapshot.matchId,
            ),
        );
        return { managers: [manager], bot: manager.status };
      },
    };
    const agent = configureAgent([profile], profile.id)(
      async () => ({ kind: 'submitted' }),
      () => {},
    );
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
    const profile: StrategyProfile = {
      id: 'boundary',
      version: 1,
      create() {
        const manager = new BotManager(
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
        return { managers: [manager], bot: manager.status };
      },
    };
    const agent = configureAgent([profile], profile.id)(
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
      static apiVersion = 1
      n = 0
      onStart({ matchId }) { this.id = matchId }
      onStep(frame) { log([this.id, ++this.n, frame.units[0].available].join('/')) }
      onGameEnd(e) { log([e.matchId, e.reason, e.result].join('/')) }
      onEnd() { log(this.id + '/cleanup') }
    }`,
  );
  const boundaries: string[] = [];
  const profile = externalProfile(entry, row => {
    if ('type' in row && row.type === 'match_end') boundaries.push(row.matchId);
  });
  let ready!: () => void;
  const agent = configureAgent([profile], profile.id)(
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
  assert.deepEqual(await behaviors.onStep(snapshot), [train, { type: 'hold_ground', unitId: 'one' }]);
  assert.equal(await production.onStep({ ...snapshot, economy: { ...snapshot.economy, credits: 799 } }), undefined);
  assert.equal(
    await production.onStep({
      ...snapshot,
      economy: {
        ...snapshot.economy,
        queued: { peacekeeper: 0, javelin: 1 },
      },
    }),
    undefined,
  );
  assert.deepEqual(nextStep({ x: 0, y: 0 }, { x: 200, y: 0 }, { originX: 0, originY: 0, rows: ['.#.', '...'] }), {
    state: 'move',
    direction: 'up',
  });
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
  assert.deepEqual(await behavior.onStep({ ...world, yards: [{ ...yard, queue }] }), {
    type: 'place',
    buildingId: 'base',
    ...plan,
  });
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
  const agent = configureAgent()(
    async intent => {
      sent.push(intent);
      return { kind: 'submitted' };
    },
    () => {},
    Date.now,
    (_intent, update) => observed.push(update.state),
  );
  function bot(name: string): StrategyProfile {
    return {
      id: 'external-bot',
      version: 1,
      create() {
        const manager = new BotManager(name, {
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
