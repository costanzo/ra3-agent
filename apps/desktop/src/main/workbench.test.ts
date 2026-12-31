import { i18n } from '../i18n';
import { BenchmarkDraft, readBenchmarkReport } from './benchmark-report';
import { MatchDiagnostics } from './match-diagnostics';
import { LocalBotLibrary } from './bot-library';
import { BridgeLauncher } from './bridge-launcher';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFile, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { brotliDecompressSync } from 'node:zlib';
import { createBot, listExamples } from '../../../../framework/scripts/bot-kit.mjs';
import {
  embedBotMetadata,
  metadataBanner,
  readProjectMetadata,
  readScriptMetadata,
} from '../../../../framework/scripts/bot-metadata.mjs';
import { collect, draw, measure } from '../../../../framework/sdk/src/debug';
import { catalogVersion } from '../../../../framework/sdk/src/catalog';
import type { Snapshot as BotSnapshot } from '../../../../framework/sdk/src';
import { overlays } from '../renderer/lib/map-diagnostics';
import { MatchMapTracker } from '../renderer/lib/map-objects';
import type { Feed, Snapshot } from '../feed';
import { openCode, upgrade, versions } from './bot-versions';
import { projectEntry, runNpm } from './bot-project';
import { Recorder } from '@runtime/bot/recorder';
import { compressRecording } from '@runtime/bot/compress-recording';
import { clipPath, MatchRecorder, readClip, readRecording, review } from './bot-recording';
import { nearestMarker, orderPoints, replayAction, replayNews, sampleAt } from '../renderer/lib/replay-timeline';
import { ReplayBuilder, type ReplayBattle, type ReplayPosition } from '../replay-battle';
import { stopLauncher } from './launcher-process';
import type { ReplayFrame } from '@runtime/bot/replay';

const kit = resolve('dist/kit');
const sdkCli = 'node_modules/@ra3-agent/sdk/dist/cli.cjs';
const testMeta = { id: 'workbench', name: 'workbench', version: '1.0.0', description: 'Local test', apiVersion: 2 };
function scriptHeader(name: string, apiVersion = testMeta.apiVersion) {
  return metadataBanner({ ...testMeta, name, apiVersion }) + '\n';
}

function trace(matchId: string, sequence: number) {
  return {
    type: 'arbitration' as const,
    trace: {
      matchId,
      sequence,
      validatedSequence: sequence,
      validatedAt: sequence * 250,
      mode: 'observe' as const,
      elapsedMs: 1,
      candidates: [],
    },
  };
}

function emptySnapshot(matchId: string, sequence = 1, source: 'native' | 'demo' = 'native'): BotSnapshot {
  return {
    source,
    matchId,
    sequence,
    capturedAt: sequence * 250,
    mode: 'observe',
    capabilities: { canControl: false, canTrain: false, canBuild: false },
    buildings: [],
    observedUnits: [],
    units: [],
    enemies: [],
    producers: [],
    yards: [],
    structures: [],
    economy: { credits: null, remainingQueueCost: 0, complete: false },
  };
}

function recordingText(rows: readonly Pick<BotSnapshot, 'matchId' | 'sequence'>[]) {
  return rows
    .flatMap(snapshot => [{ snapshot, results: [] }, trace(snapshot.matchId, snapshot.sequence)])
    .map(row => JSON.stringify(row))
    .join('\n');
}
process.env.npm_config_offline = 'true';
const npm = (root: string, task: 'install' | 'build') => runNpm(root, task, console.log).result;

function prepareBot(id: string) {
  return { type: 'prepare', id, mode: 'demo', autoControl: false } as const;
}

test('startup waits for the first poll and reuses an external session across renderer reloads', async t => {
  let feed: Feed = { connection: 'connecting' };
  const launcher = new BridgeLauncher(
    () => feed,
    '.',
    () => {},
  );
  const probe = t.mock.method(launcher, 'executable', async () => undefined);
  launcher.initialize('demo');
  assert.equal(probe.mock.callCount(), 0);
  feed = mapFeed(1, []);
  launcher.observe(feed);
  launcher.initialize('native');
  assert.equal(launcher.ready('native'), true);
  assert.equal(launcher.ready('demo'), false);
  const stopBot = t.mock.fn(async () => ({ ok: true }) as const);
  assert.equal((await launcher.switchMode('demo', stopBot)).ok, false);
  assert.equal(stopBot.mock.callCount(), 0);
  launcher.observe({ connection: 'disconnected' });
  await launcher.close();
  assert.equal(probe.mock.callCount(), 0);
});

test('missing components retry after a delay without blocking offline work or duplicating probes', async t => {
  const feed: Feed = { connection: 'disconnected' };
  const launcher = new BridgeLauncher(
    () => feed,
    '.',
    () => {},
  );
  const probe = t.mock.method(launcher, 'executable', async () => undefined);
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  launcher.initialize('demo');
  launcher.initialize('native');
  launcher.observe(feed);
  assert.equal(launcher.switching, false);
  await new Promise(resolve => setImmediate(resolve));
  launcher.observe(feed);
  assert.equal(probe.mock.callCount(), 1);
  now += 10000;
  launcher.observe(feed);
  assert.equal(probe.mock.callCount(), 2);
  await launcher.close();
});

test('an unexpected child exit restarts the last successful mode once after a delay', async t => {
  let feed: Feed = { connection: 'disconnected' };
  const launcher = new BridgeLauncher(
    () => feed,
    '.',
    () => {},
  );
  const processes: EventEmitter[] = [];
  const modes: string[] = [];
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(launcher, 'executable', async () => 'test');
  t.mock.method(childProcess, 'spawn', (_path: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
    const child = Object.assign(new EventEmitter(), {
      exitCode: null,
      signalCode: null,
      stdin: { end: () => setImmediate(() => child.emit('close')) },
    });
    child.once('close', () => {
      feed = { connection: 'disconnected' };
    });
    const mode = options.env.RA3_AGENT_DESKTOP_MODE;
    assert.ok(mode === 'demo' || mode === 'native');
    modes.push(mode);
    processes.push(child);
    const connected = mapFeed(1, []);
    feed = { ...connected, status: { ...connected.status, source: mode } };
    return child;
  });
  launcher.initialize('native');
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(launcher.ready('native'));
  const stopBot = t.mock.fn(async () => ({ ok: true }) as const);
  assert.ok((await launcher.switchMode('demo', stopBot)).ok);
  assert.equal(stopBot.mock.callCount(), 1);
  processes[1].emit('close');
  launcher.observe(feed);
  assert.deepEqual(modes, ['native', 'demo']);
  now += 1500;
  launcher.observe(feed);
  launcher.observe(feed);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(modes, ['native', 'demo', 'demo']);
  assert.ok(launcher.ready('demo'));
  await launcher.close();
  launcher.observe(feed);
  assert.equal(processes.length, 3);
});

test('quitting during executable lookup cancels the pending launch', async t => {
  const launcher = new BridgeLauncher(
    () => ({ connection: 'disconnected' }),
    '.',
    () => {},
  );
  const spawn = t.mock.method(childProcess, 'spawn', () => assert.fail('spawned while closing'));
  t.mock.method(launcher, 'executable', async () => 'test');
  launcher.initialize('demo');
  await launcher.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(spawn.mock.callCount(), 0);
});

test('switching modes clears native session diagnostics without masking unexpected disconnects', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-mode-'));
  t.after(() => rm(dir, { recursive: true }));
  const diagnostics = new MatchDiagnostics(dir, 'test');
  diagnostics.observe(mapFeed(1, []));
  diagnostics.observe({ connection: 'disconnected' }, 10, true);
  diagnostics.observe({ connection: 'disconnected' });
  await diagnostics.flush();
  assert.deepEqual(await readdir(dir), []);
  diagnostics.observe(mapFeed(2, []));
  diagnostics.observe({ connection: 'disconnected' });
  await diagnostics.flush();
  assert.equal((await readdir(dir)).length, 1);
});

test('desktop closes the launcher pipe and waits for a clean exit', async () => {
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()']);
  const closed = once(child, 'close');
  await stopLauncher(child);
  assert.equal(child.killed, false);
  assert.equal(child.exitCode, 0);
  assert.deepEqual(await closed, [0, null]);
});

test('desktop terminates a launcher that ignores EOF past the deadline', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  const closed = once(child, 'close');
  await stopLauncher(child, 50);
  await closed;
  assert.equal(child.killed, true);
});

for (const type of ['install', 'upgrade'] as const) {
  test(`stopping the active bot leaves another project's ${type} and its result intact`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'ra3-independent-'));
    t.after(() => rm(dir, { recursive: true }));
    const project = join(dir, 'project');
    await createBot(kit, project, 'hello-bot');
    const original = await readFile(join(project, 'package.json'), 'utf8');
    const library = new LocalBotLibrary(
      join(dir, 'robots.json'),
      resolve('dist/main'),
      () => {},
      () => {},
      () => {},
    );
    t.after(() => library.close());
    assert.ok((await library.run(prepareBot('hello-bot'))).ok);
    assert.ok((await library.add('project', project)).ok);
    const id = library.state.selectedId!;
    const child = Object.assign(new EventEmitter(), {
      pid: 123,
      exitCode: null,
      signalCode: null,
      kill: () => assert.fail('unrelated install cancelled'),
    });
    const invoked = once(child, 'started');
    const spawn = t.mock.method(childProcess, 'spawn', () => {
      child.emit('started');
      return child;
    });
    const operation = library.run({ type, id });
    await invoked;
    assert.equal(library.state.work[id]?.phase, 'installing');
    await library.run({ type: 'stop' });
    assert.equal(library.state.activeId, null);
    assert.equal(spawn.mock.callCount(), 1);
    child.emit('close', type === 'install' ? 0 : 1);
    const reply = await operation;
    if (type === 'install') {
      assert.ok(reply.ok);
      assert.equal(library.state.work[id]?.message, '依赖已安装。');
    } else {
      assert.ok(!reply.ok && reply.reason.includes('已恢复原版本'));
      assert.equal(library.state.work[id]?.phase, 'error');
      assert.equal(await readFile(join(project, 'package.json'), 'utf8'), original);
    }
  });
}

test('stop still cancels a pending bot start before activation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-stop-'));
  t.after(() => rm(dir, { recursive: true }));
  const started: string[] = [];
  const library = new LocalBotLibrary(
    join(dir, 'robots.json'),
    resolve('dist/main'),
    bot => {
      if (bot) started.push(bot.name);
    },
    () => {},
    () => {},
  );
  t.after(() => library.close());
  const starting = library.run(prepareBot('hello-bot'));
  await library.run({ type: 'stop' });
  await starting;
  assert.equal(library.state.activeId, null);
  assert.deepEqual(started, []);
});

test('only a prepared bot can request automatic control in the selected game mode', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-prepare-'));
  t.after(() => rm(dir, { recursive: true }));
  const library = new LocalBotLibrary(
    join(dir, 'robots.json'),
    resolve('dist/main'),
    () => {},
    () => {},
    () => {},
  );
  t.after(() => library.close());
  const id = 'allied-baseline';
  const prepare = { type: 'prepare', id, mode: 'native', autoControl: true } as const;
  const pending = library.run(prepare);
  await library.run({ type: 'stop' });
  await pending;
  assert.equal(library.state.activeId, null);
  assert.equal(library.state.autoControl, undefined);
  assert.ok((await library.run(prepare)).ok);
  assert.equal(library.state.autoControl, 'native');
  assert.ok((await library.run({ type: 'reload', id })).ok);
  assert.equal(library.state.autoControl, undefined);
  await library.run({ type: 'stop' });
  assert.ok((await library.run({ ...prepare, mode: 'demo' })).ok);
  assert.equal(library.state.autoControl, 'demo');
  await library.run({ type: 'stop' });
  assert.equal(library.state.autoControl, undefined);
  assert.ok((await library.run({ ...prepare, autoControl: false })).ok);
  assert.equal(library.state.activeId, id);
  assert.equal(library.state.autoControl, undefined);
});

async function compressedClip(recorder: MatchRecorder, dir: string, file: string) {
  await recorder.whenIdle();
  const path = clipPath(dir, file + '.br');
  return brotliDecompressSync(await readFile(path))
    .toString('utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
}

test('history can open a finished game immediately and after compression while the bot stays ready', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-finished-'));
  t.after(() => rm(dir, { recursive: true }));
  const recorder = new MatchRecorder(() => {});
  recorder.reset({ directory: dir, botId: 'bot', mode: 'native' });
  const write = recorder.writer();
  const input = (matchId: string) => ({
    snapshot: emptySnapshot(matchId),
    results: [],
  });
  write(input('first'));
  write(trace('first', 1));
  const file = recorder.current!.file;
  write({ type: 'match_end', reason: 'left_match', matchId: 'first', results: [] });
  assert.equal(recorder.current, undefined);
  assert.equal(recorder.last?.file, file);
  const immediate = await readClip(dir, file);
  assert.equal(immediate?.frames[0].matchId, 'first');
  await recorder.whenIdle();
  const archived = await readClip(dir, file);
  assert.equal(archived?.file, clipPath(dir, file + '.br'));
  assert.deepEqual(archived?.frames, immediate?.frames);
  assert.deepEqual(await readClip(dir, file + '.br'), archived);
  assert.deepEqual(await readdir(dir), [file + '.br']);
  write(input('second'));
  assert.equal(recorder.last?.matchId, 'second');
  recorder.close();
  await recorder.whenIdle();
});

test('prepared observation records the first input of each match, respecting manual stops and bot changes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-auto-record-'));
  t.after(() => rm(dir, { recursive: true }));
  const library = new LocalBotLibrary(
    join(dir, 'robots.json'),
    resolve('dist/main'),
    () => {},
    () => {},
    () => {},
  );
  t.after(() => library.close());
  const id = 'allied-baseline';
  const setup = { type: 'prepare', id, mode: 'native', autoControl: false, autoRecord: true } as const;
  assert.ok((await library.run(setup, dir)).ok);
  assert.equal(library.state.autoControl, undefined);
  let match = 'first';
  const write = library.recorder.writer(matchId => matchId === match);
  const input = (matchId: string, sequence = 1) => ({
    snapshot: emptySnapshot(matchId, sequence),
    results: [],
  });
  write({ type: 'discarded', matchId: match, sequence: 0, reason: 'late' });
  write(input('other'));
  write({ snapshot: { ...input(match).snapshot, source: 'demo' }, results: [] });
  assert.deepEqual(await readdir(dir), []);
  write(input(match));
  const first = library.state.recording!;
  assert.equal(first.botId, id);
  assert.equal(library.state.lastRecording?.file, first.file);
  assert.ok((await library.run({ type: 'finish-record', file: first.file })).ok);
  write(input(match, 2));
  assert.equal(library.state.recording, undefined);
  assert.deepEqual(await compressedClip(library.recorder, dir, first.file), [
    { ...input(match), catalogVersion },
    { type: 'discarded', matchId: match, sequence: 1, reason: '录制已停止' },
  ]);
  write({ type: 'match_end', reason: 'left_match', matchId: match, results: [] });
  match = 'second';
  write(input(match));
  const second = library.state.recording!;
  assert.notEqual(first.file, second.file);
  assert.equal(second.matchId, match);
  write(input('first', 3));
  write(trace(match, 1));
  write({ type: 'match_end', reason: 'left_match', matchId: match, results: [] });
  assert.equal(library.state.recording, undefined);
  const replay = await readClip(dir, second.file);
  assert.ok(replay);
  assert.deepEqual(
    replay.frames.map(frame => [frame.matchId, frame.sequence]),
    [['second', 1]],
  );
  match = 'third';
  write(input(match));
  assert.equal(library.state.lastRecording?.matchId, match);
  await library.run({ type: 'stop' });
  assert.equal(library.state.recording, undefined);
  match = 'fourth';
  write(input(match));
  assert.ok((await library.run({ ...setup, autoRecord: false }, dir)).ok);
  library.recorder.writer()(input(match));
  await library.recorder.whenIdle();
  assert.deepEqual(
    (await readdir(dir)).sort(),
    [first, second, library.state.lastRecording!].map(c => c.file + '.br').sort(),
  );
});

test('automatic recording resumes after interruption but does not retry a failed write every frame', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-resume-'));
  t.after(() => rm(dir, { recursive: true }));
  const recorder = new MatchRecorder(() => {});
  const auto = { directory: dir, botId: 'bot', mode: 'demo' } as const;
  recorder.reset(auto);
  const write = recorder.writer();
  const snapshot = {
    ...emptySnapshot('first', 1, 'demo'),
    terrain: {
      name: 'island',
      width: 1,
      height: 1,
      columns: 2,
      rows: 2,
      waterHeight: 0,
      elevations: [0, 0, 0, 0],
      step: 1,
    },
  };
  write({ snapshot, results: [] });
  const first = recorder.current!;
  recorder.interrupt();
  write({ snapshot: { ...snapshot, sequence: 2, terrain: undefined }, results: [], reuseTerrain: true });
  const resumed = recorder.current!;
  recorder.close();
  assert.notEqual(resumed.file, first.file);
  assert.equal((await compressedClip(recorder, dir, resumed.file))[0].snapshot.terrain.name, 'island');
  recorder.reset({ ...auto, directory: join(dir, 'missing') });
  const failed = recorder.writer();
  failed({ snapshot, results: [] });
  assert.match(recorder.error ?? '', /无法保存/);
  assert.ok(!recorder.error?.includes(dir));
  assert.equal(recorder.current, undefined);
  await mkdir(join(dir, 'missing'));
  failed({ snapshot, results: [] });
  assert.equal(recorder.current, undefined);
  failed({ snapshot: { ...snapshot, matchId: 'next' }, results: [] });
  assert.equal(recorder.last?.matchId, 'next');
  assert.equal(recorder.error, undefined);
  recorder.close();
  await recorder.whenIdle();
});

test('live recording starts on a full input without restarting the bot or changing its control mode', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-record-'));
  t.after(() => rm(dir, { recursive: true }));
  let launches = 0;
  let pauses = 0;
  const library = new LocalBotLibrary(
    join(dir, 'robots.json'),
    resolve('dist/main'),
    () => launches++,
    () => pauses++,
    () => {},
  );
  t.after(() => library.close());
  const id = 'allied-baseline';
  const record = { type: 'record', id, matchId: 'first' } as const;
  assert.equal((await library.run(record, dir)).ok, false);
  assert.ok((await library.run({ type: 'prepare', id, mode: 'demo', autoControl: true })).ok);
  const write = library.recorder.writer();
  const snapshot = {
    ...emptySnapshot('first', 1, 'demo'),
    terrain: {
      name: 'island',
      width: 1,
      height: 1,
      columns: 2,
      rows: 2,
      waterHeight: 0,
      elevations: [0, 0, 0, 0],
      step: 1,
    },
  };
  write({ snapshot, results: [] });
  assert.ok((await library.run(record, dir)).ok);
  const file = library.state.recording!.file;
  assert.equal((await library.run(record, dir)).ok, false);
  write({ type: 'discarded', matchId: 'first', sequence: 1, reason: 'late' });
  write({ snapshot: { ...snapshot, matchId: 'other' }, results: [] });
  const beforeInput = library.state.lastRecording;
  assert.equal(beforeInput, undefined);
  const step = { snapshot: { ...snapshot, terrain: undefined, sequence: 2 }, results: [], reuseTerrain: true };
  write(step);
  assert.equal(step.snapshot.terrain, undefined);
  assert.equal(library.state.lastRecording?.file, file);
  assert.ok((await library.run({ type: 'finish-record', file })).ok);
  const [row, discarded] = await compressedClip(library.recorder, dir, file);
  assert.equal(discarded.type, 'discarded');
  assert.equal(row.snapshot.sequence, 2);
  assert.deepEqual(row.catalogVersion, catalogVersion);
  assert.equal(row.snapshot.terrain.name, 'island');
  assert.equal(row.reuseTerrain, undefined);
  assert.ok((await library.run(record, dir)).ok);
  assert.equal((await library.run({ type: 'finish-record', file })).ok, false);
  const second = library.state.recording!.file;
  write(step);
  write(trace('first', step.snapshot.sequence));
  write({ type: 'match_end', reason: 'left_match', matchId: 'first', results: [] });
  assert.equal(library.state.recording, undefined);
  assert.equal((await compressedClip(library.recorder, dir, second)).length, 3);
  assert.equal(library.state.autoControl, 'demo');
  assert.equal(library.state.activeId, id);
  assert.equal(launches, 1);
  assert.equal(pauses, 0);
});

test('compression failure keeps the original clip playable and shutdown drains the next clip', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-archive-'));
  t.after(() => rm(dir, { recursive: true }));
  const library = new LocalBotLibrary(
    join(dir, 'robots.json'),
    resolve('dist/main'),
    () => {},
    () => {},
    () => {},
  );
  const recorder = library.recorder;
  const write = recorder.writer();
  const row = { snapshot: emptySnapshot('m'), results: [] };
  recorder.start(dir, 'm', 'bot');
  write(row);
  const file = recorder.current!.file;
  const raw = clipPath(dir, file);
  assert.deepEqual(JSON.parse(await readFile(raw, 'utf8')), { ...row, catalogVersion });
  await writeFile(raw + '.br', 'existing');
  const warning = t.mock.method(console, 'warn', () => {});
  recorder.close();
  recorder.start(dir, 'm', 'bot');
  write(row);
  const next = recorder.current!.file;
  await library.close();
  assert.equal(warning.mock.callCount(), 1);
  assert.equal((await readClip(dir, file))?.file, raw);
  assert.equal((await readClip(dir, file))?.frames.length, 1);
  assert.equal(await readFile(raw + '.br', 'utf8'), 'existing');
  assert.deepEqual((await compressedClip(recorder, dir, next))[0], { ...row, catalogVersion });
  assert.deepEqual((await readdir(dir)).sort(), [file, file + '.br', next + '.br'].sort());
  assert.equal(recorder.error, undefined);
  await assert.rejects(readClip(dir, '../' + next + '.br'), /文件名无效/);
  await assert.rejects(readClip(dir, next + '.br.tmp'), /文件名无效/);
  await assert.rejects(review('bot', join(dir, 'simulate.jsonl.br'), dir, true), /保存为 JSONL/);
});

test('history recycles only selected segments, including a pending archive and an uncompressed JSONL', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-history-'));
  t.after(() => rm(dir, { recursive: true }));
  const recorder = new MatchRecorder(() => {});
  const write = recorder.writer();
  recorder.start(dir, 'first', 'bot');
  const file = recorder.current!.file;
  write({ snapshot: emptySnapshot('first'), results: [] });
  recorder.close();
  const uncompressed = 'record-1798199076728-c069ed02-5efb-4cff-9c5f-496968c1dff9.jsonl';
  const unrelated = 'record-1798199076842-fb3896d8-9c6d-4383-bf03-acc5d92c336a.jsonl.br';
  const missing = 'record-1798198856432-2bce8209-e3c6-4c66-ae7c-50494b529ac4.jsonl';
  for (const name of [uncompressed, unrelated, 'original.RA3Replay', 'simulate.jsonl'])
    await writeFile(join(dir, name), '');
  const moved: string[] = [];
  await recorder.trashClips(dir, [file, file + '.br', uncompressed, missing], async path => {
    moved.push(path);
  });
  assert.deepEqual(moved, [join(dir, file + '.br'), join(dir, uncompressed)]);
  await assert.rejects(
    recorder.trashClips(dir, [uncompressed], async () => {
      throw new Error('busy');
    }),
    /busy/,
  );
  assert.equal(await readFile(join(dir, uncompressed), 'utf8'), '');
});

test('history validates the full selection before recycling and protects active files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-history-guard-'));
  t.after(() => rm(dir, { recursive: true }));
  const recorder = new MatchRecorder(() => {});
  recorder.start(dir, 'active', 'bot');
  const active = recorder.current!.file;
  const other = 'record-1798199076728-c069ed02-5efb-4cff-9c5f-496968c1dff9.jsonl';
  await writeFile(join(dir, other), 'old');
  let calls = 0;
  const trash = async () => {
    calls++;
  };
  for (const file of [active, active + '.br', '../' + other, other + '.tmp', 'manual.jsonl', 'original.RA3Replay']) {
    await assert.rejects(recorder.trashClips(dir, [other, file], trash));
  }
  const folder = 'record-1798199076842-fb3896d8-9c6d-4383-bf03-acc5d92c336a.jsonl';
  await mkdir(join(dir, folder));
  await assert.rejects(recorder.trashClips(dir, [other, folder], trash));
  assert.equal(calls, 0);
  assert.equal(recorder.current?.file, active);
  recorder.close();
});

test('recording rejects foreign paths and stale writers, skips empty clips and isolates storage errors', async () => {
  assert.throws(() => clipPath('recordings', '../other.jsonl'));
  const recorder = new MatchRecorder(() => {});
  const old = recorder.writer();
  const write = recorder.writer();
  const directory = join(tmpdir(), 'ra3-record-missing-' + Date.now(), 'missing');
  const row = { snapshot: emptySnapshot('match'), results: [] };
  recorder.start(directory, 'match', 'bot');
  old(row);
  assert.ok(recorder.current);
  write({ type: 'match_end', reason: 'left_match', matchId: 'match', results: [] });
  assert.equal(recorder.current, undefined);
  assert.equal(recorder.last, undefined);
  assert.equal(recorder.error, undefined);
  recorder.start(directory, 'match', 'bot');
  write(row);
  assert.match(recorder.error ?? '', /无法保存/);
  assert.equal(recorder.current, undefined);
  assert.equal(recorder.last, undefined);
});

test('replay hover uses the nearest visible marker and clears after movement, exit or loss of sight', () => {
  const one = { x: 101, y: 93 };
  const two = { x: 105, y: 100 };
  const pointer = { x: 103, y: 101 };
  assert.equal(nearestMarker([one, two], pointer, 10), two);
  assert.equal(nearestMarker([two, one], pointer, 10), two);
  assert.equal(nearestMarker([one], pointer, 10), one);
  assert.equal(nearestMarker([{ x: 120, y: 100 }], pointer, 10), undefined);
  assert.equal(nearestMarker([], pointer, 10), undefined);
  assert.equal(nearestMarker([one, two], undefined, 10), undefined);
});

test('复盘区分敌方建筑摧毁、单位消灭和我方损失，只在确认空地后补报跳过零血帧的建筑', () => {
  const frame = (time: number, ...positions: ReplayPosition[]) => ({
    time,
    credits: null,
    units: null,
    buildings: null,
    positions,
  });
  const scout: ReplayPosition = [0, 10, 10, 100];
  const battle: ReplayBattle = {
    matchId: 'one',
    offset: 0,
    bounds: { x: 0, y: 0, width: 500, height: 500 },
    objects: [
      { side: 'local', building: false, id: 'a', type: 'peacekeeper' },
      { side: 'enemy', building: true, id: 'b', type: 'power_plant' },
      { side: 'enemy', building: true, id: 'c', type: 'refinery' },
      { side: 'local', building: true, id: 'd', type: 'barracks' },
    ],
    samples: [
      frame(0, scout, [1, 30, 30, 60], [2, 40, 40, 60], [3, 80, 80, 10]),
      frame(250, scout, [1, 30, 30, 0], [2, 40, 40, 10], [3, 80, 80, 0]),
      frame(500, scout),
      frame(1000, scout),
      frame(1500, scout),
    ],
  };
  const news = replayNews(battle);
  assert.deepEqual(
    news[1].slice(0, 2).map(e => [e.kind, e.text]),
    [
      ['lost', '我方新兵训练营'],
      ['destroyed', '敌方发电厂'],
    ],
  );
  assert.equal(news[3], news[1]);
  assert.equal(news[4][0].text, '敌方矿石精炼厂');
  assert.equal(news[4][0].kind, 'destroyed');
  assert.equal(news[4][0].index, 4);
  // Rounding can leave the final few hits indistinguishable at 1%.
  const rounded = [
    frame(0, scout, [2, 40, 40, 2]),
    ...[100, 500, 1000].map(t => frame(t, scout, [2, 40, 40, 1])),
    ...[1101, 1601, 2101].map(t => frame(t, scout)),
  ];
  assert.equal(replayNews({ ...battle, samples: rounded }).at(-1)?.[0].kind, 'destroyed');
  for (const change of [
    { incomplete: true },
    { breakBefore: true },
    { positions: [[0, 300, 300, 100] as ReplayPosition] },
  ]) {
    const samples = battle.samples.map((s, i) => (i === 3 ? { ...s, ...change } : s));
    assert.ok(!replayNews({ ...battle, samples })[4].some(e => e.kind === 'destroyed' && e.text.includes('精炼厂')));
  }
});

test('visual replay aligns decisions, late terrain, observed targets and time without leaking across games', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-timeline-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = join(dir, 'history.jsonl');
  const terrain = {
    name: 'map_mp_2_rao1',
    width: 100,
    height: 100,
    step: 100,
    columns: 2,
    rows: 2,
    elevations: [0, 1, 1, 2],
    waterHeight: null,
  };
  const local = {
    id: 'local',
    controlId: 'actor',
    ownership: 'local',
    typeId: 'Peacekeeper',
    position: { x: 10, y: 20 },
  };
  const enemy = {
    id: 'target',
    playerId: 2,
    ownership: 'enemy',
    typeId: 'ImperialWarrior',
    position: { x: 40, y: 55 },
    health: { current: 90, max: 100 },
  };
  const first = {
    matchId: 'one',
    sequence: 1,
    capturedAt: 5000,
    mode: 'observe',
    observedUnits: [local],
    buildings: [],
    economy: { credits: 1000 },
    roster: { self: { unitCount: 3, buildingCount: 0 } },
  };
  const second = { ...first, sequence: 2, capturedAt: 5120, terrain, observedUnits: [local, enemy] };
  const killed = { ...enemy, health: { current: 0, max: 100 } };
  const step = (snapshot: object) => ({ snapshot, results: [] });
  const rows = [
    step(first),
    { type: 'discarded', matchId: 'one', sequence: 1, reason: 'paused' },
    step(second),
    trace('one', 2),
    step({ ...first, sequence: 3, capturedAt: 5350, observedUnits: [local, enemy, { ...enemy, id: 'next' }] }),
    trace('one', 3),
    step({ ...first, sequence: 4, capturedAt: 5600, observedUnits: [local, killed] }),
    trace('one', 4),
    step({ ...first, sequence: 5, capturedAt: 9000, observedUnits: [] }),
    trace('one', 5),
    { type: 'match_end', reason: 'left_match', matchId: 'one', results: [] },
    step({
      matchId: 'two',
      sequence: 1,
      capturedAt: 1,
      buildings: [],
      units: [{ id: 'unobserved', kind: 'attack_dog', position: { x: 100, y: 200 } }],
      observedUnits: [
        { id: 'scout', ownership: 'local', contained: false, typeId: 'attack_dog', position: { x: 100, y: 200 } },
      ],
    }),
    trace('two', 1),
  ];
  await writeFile(file, rows.map(row => JSON.stringify(row)).join('\n'));
  const { frames, battles } = await readRecording(file);
  assert.equal(frames.length, 6);
  assert.equal(frames[0].discarded, 'paused');
  assert.deepEqual(frames[1].recordedCandidates, []);
  assert.deepEqual(
    battles.map(b => [b.matchId, b.offset, b.samples.length]),
    [
      ['one', 0, 5],
      ['two', 5, 1],
    ],
  );
  const [one, two] = battles;
  assert.deepEqual(one.terrain, terrain);
  assert.equal(one.samples[0].units, 3);
  assert.equal(one.samples[0].credits, 1000);
  assert.deepEqual(
    one.samples.map(s => s.time),
    [0, 120, 350, 600, 4000],
  );
  assert.deepEqual(
    [0, 119, 120, 121, 4000, 5000].map(ms => sampleAt(one.samples, ms)),
    [0, 0, 1, 1, 4, 4],
  );
  const attack = { type: 'attack', targetType: 'unit', unitId: 'actor', targetId: 'target', playerId: 2 } as const;
  assert.equal(orderPoints(one, one.samples[0], attack).to, undefined);
  const points = orderPoints(one, one.samples[1], attack);
  assert.equal(points.from?.x, 10);
  assert.equal(points.to?.y, 55);
  assert.equal(orderPoints(one, one.samples[1], { ...attack, playerId: 3 }).to, undefined);
  const news = replayNews(one);
  assert.deepEqual(
    news[0].map(n => n.kind),
    ['observation'],
  );
  assert.equal(news[1][0].text, '敌方帝国武士');
  assert.equal(news[2][0].text, '敌方帝国武士 ×2');
  assert.equal(news[3][0].kind, 'eliminated');
  assert.equal(news[3][0].text, '敌方帝国武士');
  assert.equal(news[4][0].kind, 'observation');
  assert.equal(
    news[4].some(n => n.kind === 'removed'),
    false,
  );
  assert.equal(two.terrain, undefined);
  assert.equal(two.samples[0].time, 0);
  assert.equal(two.samples[0].credits, null);
  assert.equal(two.objects.length, 1);
  assert.equal(two.objects.length, 1);
  assert.equal(two.objects[0].id, 'scout');
  const move = { type: 'move', unitId: 'scout', target: { x: 100.4, y: 249.8 } } as const;
  assert.equal(replayAction(move), 'scout 移动至 (100, 250)');
  assert.equal(move.target.y, 249.8);
  assert.deepEqual(orderPoints(two, two.samples[0], move).to, move.target);
  await i18n.changeLanguage('en-US');
  try {
    const translated = replayNews(one);
    const identity = (frames: typeof news) =>
      frames.map(events => events.map(({ id, kind, time, index }) => [id, kind, time, index]));
    assert.deepEqual(identity(translated), identity(news));
    assert.equal(translated[2][0].text, 'Enemy Imperial Warrior ×2');
    assert.equal(sampleAt(one.samples, 350), 2);
    assert.deepEqual(orderPoints(one, one.samples[1], attack), points);
  } finally {
    await i18n.changeLanguage('zh-CN');
  }
});

test('first launch selects Allied, remembers the choice and never auto-starts a saved bot', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-choices-'));
  t.after(() => rm(dir, { recursive: true }));
  const metadata = join(dir, 'robots.json');
  const started: string[] = [];
  const load = async () => {
    const library = new LocalBotLibrary(
      metadata,
      resolve('dist/main'),
      bot => {
        if (bot) started.push(bot.entry);
      },
      () => {},
      () => {},
    );
    t.after(() => library.close());
    await library.load();
    return library;
  };
  const first = await load();
  for (const id of first.state.templates) {
    const source = await readProjectMetadata(resolve('../../framework/examples', id));
    assert.ok(source);
    assert.equal(first.state.templateNames?.[id], source.name);
  }
  for (const item of first.state.items) {
    const source = await readProjectMetadata(resolve('../../framework/examples', item.id));
    assert.ok(source);
    assert.deepEqual(item.metadata, source);
    assert.equal(item.name, source.name);
  }
  assert.equal(first.state.selectedId, 'allied-baseline');
  assert.equal(first.state.activeId, null);
  assert.deepEqual(started, []);
  assert.ok((await first.run(prepareBot('allied-baseline'))).ok);
  assert.equal(started[0], resolve('dist/main/allied-baseline.cjs'));
  await first.run({ type: 'stop' });
  assert.ok((await first.run({ type: 'select', id: 'hello-bot' })).ok);
  const second = await load();
  assert.equal(second.state.selectedId, 'hello-bot');
  assert.equal(second.state.activeId, null);
  assert.equal(started.length, 1);
  assert.ok((await second.run(prepareBot('hello-bot'))).ok);
  assert.equal(started[1], resolve('dist/main/hello-bot.cjs'));
  await second.run({ type: 'stop' });
  assert.ok((await second.run(prepareBot('allied-infantry-rush'))).ok);
  assert.equal(started[2], resolve('dist/main/allied-infantry-rush.cjs'));
  await second.run({ type: 'stop' });
  assert.ok((await second.run(prepareBot('allied-air-rush'))).ok);
  assert.equal(started[3], resolve('dist/main/allied-air-rush.cjs'));
  await second.run({ type: 'stop' });
  assert.ok((await second.run(prepareBot('allied-armored-push'))).ok);
  assert.equal(started[4], resolve('dist/main/allied-armored-push.cjs'));
  await second.run({ type: 'stop' });
  assert.ok((await second.run(prepareBot('allied-joint-offensive'))).ok);
  assert.equal(started[5], resolve('dist/main/allied-joint-offensive.cjs'));
  await second.run({ type: 'stop' });
  const script = join(dir, 'test.cjs');
  await writeFile(script, scriptHeader('test'));
  assert.ok((await second.add('script', script)).ok);
  const third = await load();
  assert.equal(third.state.selectedId, second.state.selectedId);
  assert.ok((await third.run({ type: 'remove', id: third.state.selectedId! })).ok);
  assert.equal((await load()).state.selectedId, 'allied-baseline');
  await writeFile(
    metadata,
    JSON.stringify({
      selectedId: 'missing',
      items: [{ kind: 'script', id: 'allied-baseline', name: 'shadow', path: script, autoReload: false }],
    }),
  );
  await assert.rejects(load(), /robots\.json/);
  assert.equal(started.length, 6);
});

test('a command-line script starts without enabling automatic control or recording', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-command-line-'));
  t.after(() => rm(dir, { recursive: true }));
  const script = join(dir, 'bot.cjs');
  await writeFile(script, scriptHeader('test') + 'module.exports = {}');
  const entries: string[] = [];
  const library = new LocalBotLibrary(
    join(dir, 'robots.json'),
    resolve('dist/main'),
    bot => {
      if (bot) entries.push(bot.entry);
    },
    () => {},
    () => {},
  );
  t.after(() => library.close());
  const invalid = join(dir, 'no-header.cjs');
  await writeFile(invalid, 'module.exports = {}');
  await assert.rejects(library.load(invalid), /RA3Bot/);
  assert.deepEqual(entries, []);
  await library.load(script);
  assert.deepEqual(entries, [await realpath(script)]);
  assert.equal(library.state.activeId, library.state.selectedId);
  assert.equal(library.state.autoControl, undefined);
  assert.equal(library.state.recording, undefined);
});

test('script metadata refreshes on import, restart and reload without executing the entry or changing local IDs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-script-metadata-'));
  t.after(() => rm(dir, { recursive: true }));
  const config = join(dir, 'robots.json');
  const script = join(dir, '自定义.cjs');
  const copy = join(dir, 'second.js');
  const starts: string[] = [];
  const open = async () => {
    const library = new LocalBotLibrary(
      config,
      resolve('dist/main'),
      bot => {
        if (bot) starts.push(bot.name);
      },
      () => {},
      () => {},
    );
    t.after(() => library.close());
    await library.load();
    return library;
  };
  const meta = { id: 'test.bot', name: '快速进攻', description: '双兵营', version: '1.0.0', apiVersion: 2 };
  const source = () => metadataBanner(meta) + '\nthrow new Error("must never run in the desktop process");';
  await writeFile(script, source());
  await writeFile(copy, source());
  const library = await open();
  assert.ok((await library.add('script', script)).ok);
  const id = library.state.selectedId!;
  assert.notEqual(id, meta.id);
  assert.deepEqual(library.state.items.find(item => item.id === id)?.metadata, meta);
  assert.ok((await library.run({ type: 'label-version', id, label: '训练' })).ok);
  assert.ok((await library.add('script', copy)).ok);
  assert.notEqual(library.state.selectedId, id);
  meta.name = '集火';
  await writeFile(script, source());
  assert.ok((await library.run({ type: 'select', id })).ok);
  assert.equal(library.state.items.find(item => item.id === id)?.name, meta.name);
  meta.version = '1.0.1';
  await writeFile(script, source());
  assert.ok((await library.add('script', script)).ok);
  assert.equal(library.state.selectedId, id);
  assert.equal(library.state.items.find(item => item.id === id)?.name, '集火');
  assert.equal(library.state.items.find(item => item.id === id)?.metadata?.version, '1.0.1');
  assert.equal(library.state.items.filter(item => item.metadata?.id === meta.id).length, 2);
  assert.equal(JSON.parse(await readFile(config, 'utf8')).items[0].metadata, undefined);

  meta.version = '1.1.0';
  await writeFile(script, source());
  const restored = await open();
  const item = () => restored.state.items.find(item => item.id === id)!;
  assert.deepEqual(item().metadata, meta);
  assert.deepEqual(starts, []);
  assert.ok((await restored.run(prepareBot(id))).ok);
  meta.version = '1.2.0';
  await writeFile(script, source());
  assert.ok((await restored.run({ type: 'select', id })).ok);
  assert.equal(item().metadata?.version, '1.1.0');
  assert.ok((await restored.run({ type: 'reload', id })).ok);
  assert.deepEqual(item().metadata, meta);
  assert.deepEqual(starts, ['集火 v1.1.0 · 训练', '集火 v1.2.0 · 训练']);
  meta.apiVersion = 99;
  await writeFile(script, source());
  const incompatible = await restored.run({ type: 'reload', id });
  assert.ok(!incompatible.ok && incompatible.reason.includes('不兼容'));
  assert.equal(starts.length, 2);
  await writeFile(script, '/* ==RA3Bot== {bad} ==/RA3Bot== */');
  const invalid = await restored.run({ type: 'reload', id });
  assert.ok(!invalid.ok && invalid.reason.includes('RA3Bot'));
  assert.equal(starts.length, 2);
  await writeFile(copy, 'module.exports = {}');
  assert.equal((await restored.add('script', copy)).ok, false);
});

test('projects require bot.json, apiVersion and ra3Bot.entry and reject incompatible APIs before build', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-project-metadata-'));
  t.after(() => rm(dir, { recursive: true }));
  const config = join(dir, 'robots.json');
  const starts: string[] = [];
  const library = new LocalBotLibrary(
    config,
    resolve('dist/main'),
    bot => {
      if (bot) starts.push(bot.name);
    },
    () => {},
    () => {},
  );
  t.after(() => library.close());
  const pkg = join(dir, 'package.json');
  const project = { name: 'test', main: 'bot.js', scripts: { build: 'node build.cjs' } };
  const save = () => writeFile(pkg, JSON.stringify({ ...project, ra3Bot: { entry: 'bot.js' } }));
  const file = join(dir, 'bot.json');
  const meta = { ...testMeta, id: 'test.project', name: '新名称', version: '2.0.0', apiVersion: 1 };
  await save();
  assert.equal((await library.add('project', dir)).ok, false);
  await writeFile(file, JSON.stringify({ ...meta, apiVersion: undefined }));
  assert.equal((await library.add('project', dir)).ok, false);
  await writeFile(file, JSON.stringify(meta));
  await writeFile(pkg, JSON.stringify(project));
  assert.equal((await library.add('project', dir)).ok, false);
  await save();
  await writeFile(join(dir, 'build.cjs'), "require('node:fs').writeFileSync('bot.js', '');");
  assert.ok((await library.add('project', dir)).ok);
  const id = library.state.selectedId!;
  const item = () => library.state.items.find(item => item.id === id)!;
  assert.equal((await versions(dir, kit)).compatible, false);
  assert.equal((await library.run(prepareBot(id))).ok, false);
  assert.deepEqual(starts, []);
  meta.apiVersion = 2;
  await writeFile(file, JSON.stringify(meta));
  assert.ok((await library.add('project', dir)).ok);
  assert.equal(library.state.selectedId, id);
  assert.equal(item().name, meta.name);
  assert.equal((await versions(dir, kit)).compatible, true);
  meta.version = '2.1.0';
  await writeFile(file, JSON.stringify(meta));
  assert.ok((await library.run(prepareBot(id))).ok);
  assert.deepEqual(item().metadata, meta);
  assert.deepEqual(starts, ['新名称 v2.1.0']);
});

test('portable skill creates a project offline and its examples make the documented decisions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-skill-'));
  t.after(() => rm(dir, { recursive: true }));
  const node = (cwd: string, ...args: string[]) => promisify(execFile)(process.execPath, args, { cwd });
  await node(resolve('../../framework'), 'scripts/pack-skill.mjs', dir);
  const root = join(dir, '独立 Bot');
  const create = () => node(dir, 'ra3-bot/scripts/create.mjs', root, 'production-bot');
  await create();
  await assert.rejects(create(), /已存在/);
  const skill = join(root, '.agents/skills/ra3-bot');
  assert.ok(!(await readdir(skill)).includes('assets'));
  const example = async (name: string) => {
    const guide = await readFile(join(skill, 'references', name + '.md'), 'utf8');
    const code = guide.replaceAll('\r\n', '\n').split('```ts\n')[1]?.split('\n```')[0];
    assert.ok(code, name);
    return code;
  };
  for (const name of ['tactics', 'production']) {
    await writeFile(join(root, 'src', name + '.ts'), await example(name));
  }
  await npm(root, 'install');
  await npm(root, 'build');
  const file = join(root, 'cases.jsonl');
  const probe = () => node(root, join(skill, 'scripts/probe.mjs'), file);
  await probe();
  await assert.rejects(probe(), /EEXIST/);
  const replay = async (name: string): Promise<ReplayFrame[]> => {
    const script = 'dist/' + name + '.js';
    await embedBotMetadata(root, join(root, script));
    const { stdout } = await node(root, sdkCli, script, '--replay', file);
    return stdout
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
  };
  const guard = await replay('tactics');
  assert.deepEqual(
    guard.flatMap(f => f.actions.map(action => [f.matchId, action])),
    [['threat', { type: 'set_stance', stance: 'hold_ground', unitId: 'actor' }]],
  );
  const plan = await replay('production');
  assert.deepEqual(
    plan.map(f => [f.matchId, f.actions.map(a => (a.type === 'train' ? a.kind : a.type))]),
    [
      ['quiet', ['javelin']],
      ['threat', ['javelin']],
      ['manual', ['javelin']],
      ['low', []],
      ['busy', []],
      ['unknown', []],
    ],
  );
});

test('a third-party multi-file bot builds, replays and imports with the published SDK alone', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'ra3-external-'));
  t.after(() => rm(temp, { recursive: true }));
  const root = join(temp, '空中巡逻');
  await createBot(kit, root, 'hello-bot');
  const meta = {
    id: 'outside.air-patrol',
    name: '独立空中巡逻',
    description: '测试两架阿波罗的补充计划',
    version: '1.0.0',
    apiVersion: 2,
  };
  await writeFile(join(root, 'bot.json'), JSON.stringify(meta));
  const guide = (await readFile('../../framework/sdk/README.md', 'utf8')).replaceAll('\r\n', '\n');
  const sample = guide.split('### 独立项目示例 · 补充两架阿波罗')[1].split('## 观测与动作')[0];
  const sources = sample
    .split('```ts\n')
    .slice(1)
    .map(block => block.split('\n```')[0]);
  assert.equal(sources.length, 2);
  await mkdir(join(root, 'src/air'));
  await writeFile(join(root, 'src/air/plan.ts'), sources[0]);
  await writeFile(join(root, 'src/bot.ts'), sources[1]);
  await npm(root, 'install');
  await npm(root, 'build');
  const node = (...args: string[]) => promisify(execFile)(process.execPath, args, { cwd: root, maxBuffer: 8000000 });
  const simulation = await node(sdkCli, 'dist/bot.js', '--simulate', 'match.jsonl');
  assert.equal(JSON.parse(simulation.stdout).length, 2);
  await node('vendor/bot-kit-build.mjs', '--bundle');
  const script = join(temp, 'renamed.cjs');
  await copyFile(join(root, 'dist/bot.cjs'), script);
  assert.deepEqual(await readScriptMetadata(script), meta);
  await node(sdkCli, script, '--replay', 'match.jsonl');
  const frame: BotSnapshot = {
    source: 'native',
    mode: 'observe',
    matchId: 'air',
    sequence: 1,
    capturedAt: 1000,
    capabilities: { canControl: false, canBuild: false, canTrain: true },
    units: [],
    observedUnits: [],
    enemies: [],
    yards: [],
    structures: [],
    buildings: [
      { id: '12', ownership: 'local', constructionYard: false, typeId: '0x5B3008B7', position: { x: 0, y: 0 } },
    ],
    producers: [{ id: '12', available: true, queue: [], costs: { AlliedFighterAircraft: 1000 } }],
    economy: { credits: 1300, remainingQueueCost: 0, complete: true },
  };
  const position = { x: 25, y: 40, z: 10 };
  const health = { current: 100, max: 100 };
  const actor = {
    id: '21',
    typeId: '0x3C82B910',
    position,
    health,
    directAttack: true,
    available: true,
    abilities: [],
  };
  const enemy = {
    id: '31',
    playerId: 2,
    typeId: '0xB74F8348',
    position: { ...position, x: 500 },
    health,
    targetKind: 'aircraft' as const,
    targetable: true,
    airborne: true,
  };
  const ready = {
    ...frame,
    economy: { ...frame.economy, credits: 800 },
    capabilities: { ...frame.capabilities, canControl: true, directAttack: true },
    actors: [actor],
    observedUnits: [{ ...actor, controlId: actor.id, ownership: 'local' as const, contained: false, playerId: 1 }],
    enemies: [enemy],
  };
  const rows = [
    frame,
    { ...frame, economy: ready.economy },
    ready,
    { ...ready, enemies: [{ ...enemy, typeId: '0x07B91527', targetKind: 'vehicle' as const, airborne: false }] },
    { ...ready, manualUnits: ['21'] },
    { ...ready, actors: [{ ...actor, directAttack: false }] },
    { ...ready, enemies: [] },
    { ...ready, enemies: [{ ...enemy, position: { ...position, x: 1200 } }] },
    {
      ...ready,
      economy: frame.economy,
      observedUnits: ['21', '22'].map(id => ({ ...ready.observedUnits[0], id, controlId: id })),
      enemies: [],
    },
  ].map((row, i) => ({ ...row, sequence: i + 1, capturedAt: 1000 + i * 250 }));
  await writeFile(
    join(root, 'air.jsonl'),
    recordingText(
      rows.map(row => ({
        ...row,
        observedUnits: [
          ...row.observedUnits,
          ...row.enemies.map(enemy => ({ ...enemy, ownership: 'enemy' as const, contained: false })),
        ],
      })),
    ),
  );
  for (const entry of ['dist/bot.js', script]) {
    const { stdout } = await node(sdkCli, entry, '--replay', 'air.jsonl');
    const actions = stdout
      .trim()
      .split('\n')
      .map(row => JSON.parse(row).actions);
    assert.deepEqual(actions, [
      [{ type: 'train', count: 1, buildingId: '12', kind: 'AlliedFighterAircraft' }],
      [],
      [{ type: 'attack', targetType: 'unit', unitId: '21', targetId: '31', playerId: 2 }],
      [],
      [],
      [],
      [],
      [],
      [],
    ]);
  }
  const path = join(temp, 'robots.json');
  const entries: string[] = [];
  const library = new LocalBotLibrary(
    path,
    resolve('dist/main'),
    bot => {
      if (bot) entries.push(bot.entry);
    },
    () => {},
    () => {},
  );
  t.after(() => library.close());
  assert.ok(!library.state.templates.includes(meta.id));
  for (const [kind, file] of [
    ['project', root],
    ['script', script],
  ] as const) {
    assert.ok((await library.add(kind, file)).ok);
    const id = library.state.selectedId!;
    assert.ok((await library.run(prepareBot(id))).ok);
    assert.equal(library.state.items.find(item => item.id === id)?.metadata?.id, meta.id);
    await library.run({ type: 'stop' });
  }
  assert.deepEqual(entries, [join(await realpath(root), 'dist/bot.js'), await realpath(script)]);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...saved, selectedId: 'retired-example' }));
  await assert.rejects(library.load(), /robots\.json/);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).selectedId, 'retired-example');
});

test('the SDK core builder runs outside the repository with the packaged declarations and CLI', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'ra3-core-'));
  t.after(() => rm(temp, { recursive: true }));
  const root = join(temp, '升阳电厂核心');
  await createBot(kit, root, 'hello-bot');
  const guide = (await readFile('../../framework/sdk/README.md', 'utf8')).replaceAll('\r\n', '\n');
  const source = guide.split('### 升阳核心示例')[1].split('```ts\n')[1].split('\n```')[0];
  await writeFile(join(root, 'src/bot.ts'), source);
  await npm(root, 'install');
  await npm(root, 'build');
  const position = { x: 120, y: 320, z: 5 };
  const health = { current: 100, max: 100 };
  const yard = {
    id: '12',
    ownership: 'local',
    playerId: 1,
    constructionYard: true,
    typeId: '0x356FA3A9',
    position,
    health,
    productionOptions: [
      {
        typeId: '0xC6B3F8AA',
        name: '电厂核心',
        cost: 800,
        requirements: { producerReady: true, upgrade: 'not_required', missingStructures: [] },
      },
    ],
  };
  const producer = { id: '12', available: true, queue: [], costs: { JapanPowerPlantEgg: 800 } };
  const self = { id: 1, unitsComplete: true, buildingsComplete: true };
  const frame = {
    source: 'native',
    mode: 'observe',
    matchId: 'core',
    sequence: 1,
    capturedAt: 1000,
    roster: { self, allies: [], enemies: [] },
    constructionComplete: true,
    capabilities: { canControl: false, canBuild: true, canTrain: true },
    units: [],
    observedUnits: [],
    enemies: [],
    yards: [],
    structures: [],
    buildings: [yard],
    producers: [producer],
    economy: { credits: 1000, remainingQueueCost: 0, complete: true },
  };
  const actor = {
    id: '42',
    typeId: '0xC6B3F8AA',
    position: { ...position, x: 250 },
    health,
    available: true,
    abilities: [{ id: 'deploy', label: '展开电厂', target: 'position' }],
  };
  const ready = {
    ...frame,
    capabilities: { ...frame.capabilities, canControl: true },
    actors: [actor],
    observedUnits: [{ ...actor, controlId: actor.id, ownership: 'local', contained: false, playerId: 1 }],
  };
  const rows = [
    frame,
    { ...frame, economy: { ...frame.economy, credits: 799 } },
    { ...frame, producers: [{ ...producer, queue: ['JapanPowerPlantEgg'] }] },
    { ...frame, producers: [{ ...producer, available: false }] },
    { ...frame, buildings: [], producers: [] },
    { ...frame, constructionComplete: false },
    { ...ready, manualUnits: ['42'] },
    { ...ready, actors: [{ ...actor, abilities: [] }] },
    { ...ready, actors: [{ ...actor, deploying: true }] },
    ready,
    {
      ...frame,
      buildings: [
        yard,
        {
          id: '70',
          typeId: '0x309480DD',
          health,
          position: actor.position,
          ownership: 'local',
          playerId: 1,
          constructionYard: false,
        },
      ],
    },
    { ...frame, source: 'demo' },
  ].map((row, i) => ({ ...row, sequence: i + 1, capturedAt: 1000 + i * 250 }));
  await writeFile(join(root, 'core.jsonl'), recordingText(rows));
  const { stdout } = await promisify(execFile)(process.execPath, [sdkCli, 'dist/bot.js', '--replay', 'core.jsonl'], {
    cwd: root,
  });
  const actions = stdout
    .trim()
    .split('\n')
    .map(line => JSON.parse(line).actions);
  assert.deepEqual(actions, [
    [{ type: 'train', count: 1, kind: 'JapanPowerPlantEgg', buildingId: '12' }],
    [],
    [],
    [],
    [],
    [],
    [],
    [],
    [],
    [{ type: 'deploy_core', unitId: '42' }],
    [],
    [],
  ]);
});

test('SDK migration preserves custom commands and avoids competing with a manually managed Runner', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'ra3-upgrade-'));
  t.after(() => rm(temp, { recursive: true }));
  const root = join(temp, 'project');
  await createBot(kit, root, 'hello-bot');
  const pkg = join(root, 'package.json');
  const manifest = JSON.parse(await readFile(pkg, 'utf8'));
  const runner = '@ra3-agent/runner';
  manifest.scripts.dev = 'node watch.js';
  manifest.scripts.start = 'node custom.js';
  manifest.scripts.test = 'node --test';
  manifest.dependencies[runner] = '0.1.0';
  await writeFile(pkg, JSON.stringify(manifest));
  assert.equal((await versions(root, kit)).upgradable, false);
  delete manifest.dependencies[runner];
  manifest.devDependencies[runner] = '0.1.0';
  await writeFile(pkg, JSON.stringify(manifest));
  assert.equal((await versions(root, kit)).upgradable, false);
  delete manifest.devDependencies[runner];
  manifest.dependencies[runner] = 'file:vendor/kit-old/ra3-agent-runner-0.1.0.tgz';
  await writeFile(pkg, JSON.stringify(manifest));
  const guide = join(root, '.agents/skills/ra3-bot/references/testing.md');
  await writeFile(guide, 'my instructions');
  await upgrade(root, kit, () => npm(root, 'install'));
  assert.deepEqual(JSON.parse(await readFile(pkg, 'utf8')).scripts, manifest.scripts);
  assert.equal(await readFile(guide, 'utf8'), 'my instructions');
  assert.equal((await versions(root, kit)).upgradable, false);
});

test('standalone templates, offline installation, dependency updates, replay and recovery', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'ra3-workbench-'));
  t.after(() => rm(temp, { recursive: true }));
  for (const template of Object.keys(listExamples(kit).templates)) {
    const root = join(temp, '测试 ' + template);
    await createBot(kit, root, template);
    assert.equal(
      await readFile(join(root, '.agents/skills/ra3-bot/SKILL.md'), 'utf8'),
      await readFile('../../skills/ra3-bot/SKILL.md', 'utf8'),
    );
    const source = join(root, 'src/bot.ts');
    const original = await readFile(source, 'utf8');
    for (const name of await readdir(join(root, 'src'), { recursive: true })) {
      if (!name.endsWith('.ts')) continue;
      const code = await readFile(join(root, 'src', name), 'utf8');
      assert.doesNotMatch(code, /from ['"](?!@ra3-agent\/sdk['"]|\.\.?\/)/);
    }
    await assert.rejects(createBot(kit, root, template), /已存在/);
    assert.equal(await readFile(source, 'utf8'), original);
    await npm(root, 'install');
    await npm(root, 'build');
    const entry = await projectEntry(root);
    const metadata = await readProjectMetadata(root);
    assert.ok(metadata);
    assert.deepEqual(await readScriptMetadata(entry), metadata);
    assert.equal((await versions(root, kit)).upgradable, false);
    const bundled = join(temp, template + '-renamed.cjs');
    await promisify(execFile)(process.execPath, ['vendor/bot-kit-build.mjs', '--bundle'], { cwd: root });
    await copyFile(join(root, 'dist/bot.cjs'), bundled);
    assert.deepEqual(await readScriptMetadata(bundled), metadata);
    // The infantry benchmark explicitly requires exactly two buildings and 37 infantry.
    if (template === 'allied-infantry-rush') {
      const suite = resolve('dist/benchmarks/infantry-rush.json');
      const run = await promisify(execFile)(
        process.execPath,
        [sdkCli, bundled, '--benchmark', suite, '--report', 'result'],
        { cwd: root },
      );
      assert.equal(JSON.parse(run.stdout).candidate.passed, 2);
    }
    if (template !== 'allied-baseline') continue;
    await assert.rejects(openCode(root, join(temp, 'no-editor')), /VS Code/);

    const pkg = join(root, 'package.json');
    const lock = join(root, 'package-lock.json');
    const oldLock = await readFile(lock, 'utf8');
    const manifest = JSON.parse(await readFile(pkg, 'utf8'));
    assert.deepEqual(Object.keys(manifest.dependencies), ['@ra3-agent/sdk']);
    assert.equal(manifest.scripts.dev, undefined);
    assert.equal(manifest.scripts.start, undefined);
    assert.equal(manifest.scripts.check, 'tsc --noEmit');
    assert.equal(manifest.scripts.test, 'npm run build && ra3-bot dist/bot.js --simulate');
    assert.equal(manifest.scripts.replay, 'ra3-bot dist/bot.js --replay');
    assert.equal(manifest.scripts.benchmark, 'ra3-bot dist/bot.js --benchmark');
    const newScripts = manifest.scripts;
    const helper = join(root, '.agents/skills/ra3-bot/scripts/replay.mjs');
    const sdkHelper = await readFile(helper, 'utf8');
    const oldHelper = sdkHelper.replaceAll('sdk', 'runner');
    await writeFile(helper, oldHelper);
    const botFile = join(root, 'bot.json');
    const botConfig = await readFile(botFile, 'utf8');
    await writeFile(botFile, JSON.stringify({ ...JSON.parse(botConfig), apiVersion: 99 }));
    assert.equal((await versions(root, kit)).compatible, false);
    await writeFile(botFile, botConfig);
    manifest.dependencies['@ra3-agent/runner'] = 'file:vendor/ra3-agent-runner-0.1.0.tgz';
    manifest.scripts = {
      build: newScripts.build,
      bundle: newScripts.bundle,
      dev: 'npm run build && ra3-bot dist/bot.js',
      start: 'ra3-bot dist/bot.js',
    };
    await writeFile(pkg, JSON.stringify(manifest));
    assert.equal((await versions(root, kit)).upgradable, true);
    manifest.dependencies['@ra3-agent/sdk'] = 'file:vendor/old.tgz';
    const old = JSON.stringify(manifest);
    await writeFile(pkg, old);
    assert.equal((await versions(root, kit)).upgradable, true);
    await assert.rejects(
      upgrade(root, kit, async () => {
        await writeFile(lock, 'broken');
        throw new Error('install failed');
      }),
      /已恢复/,
    );
    assert.equal(await readFile(pkg, 'utf8'), old);
    assert.equal(await readFile(lock, 'utf8'), oldLock);
    assert.equal(await readFile(helper, 'utf8'), oldHelper);
    await npm(root, 'build');
    await upgrade(root, kit, () => npm(root, 'install'));
    assert.equal((await versions(root, kit)).upgradable, false);
    const upgraded = JSON.parse(await readFile(pkg, 'utf8'));
    assert.deepEqual(Object.keys(upgraded.dependencies), ['@ra3-agent/sdk']);
    assert.deepEqual(upgraded.scripts, newScripts);
    assert.doesNotMatch(await readFile(lock, 'utf8'), /@ra3-agent\/runner/);
    assert.equal(await readFile(helper, 'utf8'), sdkHelper);
    assert.equal(await readFile(source, 'utf8'), original);
    await npm(root, 'build');

    const file = join(temp, 'demo.jsonl');
    const { frames, summary } = await review(entry, file, root, true);
    assert.equal(frames.length, 200);
    const recorded = await readRecording(file);
    const compressed = await compressRecording(file);
    const restored = await readRecording(compressed);
    assert.deepEqual(restored.frames, recorded.frames);
    assert.deepEqual(restored.battles, recorded.battles);
    const recalculated = await review(entry, compressed, root, false);
    assert.equal(recalculated.frames.length, frames.length);
    assert.ok(recalculated.frames.every(row => row.matchesRecording));
    assert.equal(recorded.frames.length, frames.length);
    assert.deepEqual(
      recorded.battles.map(b => [b.offset, b.samples.length]),
      [
        [0, 100],
        [100, 100],
      ],
    );
    assert.ok(recorded.battles.every(b => b.samples[0].time === 0 && b.terrain?.name === 'offline'));
    assert.deepEqual(
      recorded.frames.map(f => f.recordedCandidates),
      frames.map(f => f.recordedCandidates),
    );
    assert.ok(recorded.frames.every(f => f.matchesRecording === undefined && !f.actions.length));
    assert.ok(frames.every(row => row.matchesRecording));
    assert.match(summary!, /达到目标.*达到目标/);
    assert.ok(frames.some(row => row.timings?.some(t => t.kind === 'manager' && t.name === 'squad')));
    assert.ok(frames.some(row => row.timings?.some(t => t.kind === 'behavior' && t.name === 'economy')));
    const recorder = new Recorder(() => {});
    assert.throws(() => recorder.start(file), /EEXIST/);
    const broken = join(temp, 'bad.jsonl');
    await writeFile(broken, '\n{bad');
    await assert.rejects(review(entry, broken, root, false), /第 2 行/);

    const run = (args: string[]) =>
      promisify(execFile)(process.execPath, [sdkCli, entry, ...args], { cwd: root, maxBuffer: 8_000_000 });
    const cli = await run(['--replay', compressed]);
    const summarize = (path: string) =>
      promisify(execFile)(process.execPath, ['.agents/skills/ra3-bot/scripts/replay.mjs', path], { cwd: root });
    const stats = JSON.parse((await summarize(file)).stdout);
    assert.equal(stats.frames, 200);
    assert.equal(stats.matched, 200);
    assert.ok(stats.proposals.train > 0);
    await assert.rejects(summarize(broken), /回放第 2 行/);
    assert.equal(
      cli.stdout
        .trim()
        .split('\n')
        .filter(line => JSON.parse(line).matchesRecording).length,
      200,
    );
    const faults = join(temp, 'faults.jsonl');
    const result = await run(['--simulate', faults, '--faults']);
    assert.deepEqual(
      JSON.parse(result.stdout).map((game: { outcome: string }) => game.outcome),
      ['interrupted', 'goal_met'],
    );
    const recovered = await review(entry, faults, root, false);
    assert.equal(recovered.frames.length, 198);
    assert.ok(recovered.frames.some(row => row.feedback.some(f => f.reason === 'observation_timeout')));
    assert.ok(recovered.frames.every(row => row.matchesRecording));
    assert.equal(recovered.frames.find(row => row.matchId === 'demo-2')?.sequence, 1);
    for (const args of [[], ['--control'], ['--record']]) await assert.rejects(run(args), /离线/);
  }
});

test('SDK CLI handles Bot metadata and recorded decisions, API mismatch and offline suite without Electron', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-sdk-'));
  t.after(() => rm(dir, { recursive: true }));
  const root = join(dir, '独立 Bot');
  await createBot(kit, root, 'allied-baseline');
  const source = join(root, 'src/example.ts');
  await writeFile(
    source,
    `import { Bot, type Snapshot } from '@ra3-agent/sdk';
    export default class Example extends Bot {
      onStep(snapshot: Snapshot) {
        const first = snapshot.units[0];
        if (first) return { type: 'set_stance' as const, stance:'hold_ground' as const, unitId: first.id };
      }
    }`,
  );
  await npm(root, 'install');
  await npm(root, 'build');
  await embedBotMetadata(root, join(root, 'dist/example.js'));
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [sdkCli, ...args], { cwd: root });
  const recording = join(root, 'example.jsonl');
  const snapshot: BotSnapshot = {
    matchId: 'example',
    sequence: 1,
    capturedAt: 250,
    mode: 'observe',
    capabilities: { canControl: true, canTrain: false, canBuild: false },
    units: [{ id: 'first', kind: 'peacekeeper', position: { x: 1, y: 2 }, available: true }],
    buildings: [],
    observedUnits: [
      {
        id: 'first',
        controlId: 'first',
        typeId: 'Peacekeeper',
        ownership: 'local',
        contained: false,
        position: { x: 1, y: 2 },
      },
    ],
    enemies: [],
    producers: [],
    yards: [],
    structures: [],
    economy: { credits: null, remainingQueueCost: 0, complete: false },
  };
  await writeFile(recording, JSON.stringify({ snapshot, results: [] }));
  await assert.rejects(run('dist/example.js', '--replay', recording), /缺少仲裁/);
  await writeFile(recording, recordingText([snapshot]));
  const replayed = await run('dist/example.js', '--replay', recording);
  assert.deepEqual(JSON.parse(replayed.stdout).actions, [
    { type: 'set_stance', stance: 'hold_ground', unitId: 'first' },
  ]);
  await writeFile(join(root, 'missing.cjs'), 'module.exports = {}');
  await assert.rejects(run('missing.cjs', '--replay', recording), /RA3Bot/);
  await writeFile(
    join(root, 'incompatible.cjs'),
    scriptHeader('bad', 99) + 'module.exports = class { static apiVersion = 99; onStep() {} }',
  );
  await assert.rejects(run('incompatible.cjs', '--replay', recording), /Bot API v99.*支持 v2/);
  const suite = join(root, 'smoke.json');
  await writeFile(suite, await readFile(resolve('../../benchmarks/smoke.json')));
  const result = await run('dist/bot.js', '--benchmark', suite, '--report', 'report');
  assert.equal(JSON.parse(result.stdout).candidate.passed, 3);
  const report = JSON.parse(await readFile(join(root, 'report/report.json'), 'utf8'));
  assert.equal(report.candidate.recovered, 6);
  assert.equal(report.candidate.errors, 0);
});

test('frame diagnostics copy points, cap output and discard invalid shapes', async () => {
  const snapshot = {} as BotSnapshot;
  const data = collect(snapshot);
  const point = { x: 10, y: 20 };
  draw(snapshot, { type: 'line', from: point, to: point });
  draw(snapshot, { type: 'path', points: [point, point] });
  draw(snapshot, { type: 'text', at: point, text: 'debug' });
  draw(snapshot, { type: 'circle', center: point, radius: NaN });
  assert.equal(data.drawings.length, 3);
  for (let i = 0; i < 100; i++) draw(snapshot, { type: 'circle', center: point, radius: 20 });
  point.x = 123;
  assert.equal(data.drawings.length, 64);
  assert.ok(data.drawings[0].type === 'line' && data.drawings[0].from.x === 10);
  assert.equal(await measure(snapshot, 'test', async () => 42), 42);
  assert.equal(data.timings[0].name, 'test');
  assert.equal(JSON.stringify(snapshot), '{}');
});

test('map layers respect visibility, layer switches, stale feeds and match identity', () => {
  const snapshot: Snapshot = {
    matchId: 'one',
    sequence: 2,
    capturedAt: new Date(500).toISOString(),
    freshness: 'fresh',
    player: { id: 1, credits: 500 },
    unitCount: 0,
    units: [],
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
  const trace = {
    matchId: 'one',
    sequence: 2,
    validatedAt: 100,
    validatedSequence: 2,
    mode: 'observe' as const,
    elapsedMs: 0,
    candidates: [],
    drawings: [{ type: 'text' as const, at: { x: 1, y: 2 }, text: 'test' }],
  };
  const layers = { threats: true, resources: true, sdk: true, tasks: true };
  assert.equal(overlays(snapshot, undefined, layers, trace).length, 2);
  assert.equal(overlays(snapshot, undefined, layers, { ...trace, matchId: 'old' }).length, 1);
  assert.equal(overlays(snapshot, undefined, { ...layers, sdk: false, threats: false }, trace).length, 0);
  assert.equal(overlays({ ...snapshot, freshness: 'stale' }, undefined, layers, trace).length, 0);
});

type MapBuilding = NonNullable<Snapshot['buildings']>[number];
const yard: MapBuilding = {
  instanceId: 'yard',
  typeId: 'yard',
  name: 'Yard',
  position: { x: 500, y: 400, z: 10 },
  localVisibility: 'visible',
  health: null,
  production: null,
};

function mapFeed(
  sequence: number,
  buildings: MapBuilding[],
  options: { units?: Snapshot['units']; enemyUnits?: Snapshot['units']; buildingCount?: number; matchId?: string } = {},
) {
  const { units = [], enemyUnits = [], buildingCount = buildings.length, matchId = 'one' } = options;
  return {
    connection: 'connected',
    sound: null,
    snapshotReason: null,
    status: {
      source: 'native',
      gameBuild: null,
      buildSupport: 'supported',
      gamePhase: 'in_match',
      snapshotState: 'fresh',
      matchId,
    },
    snapshot: {
      matchId,
      sequence,
      capturedAt: new Date(sequence * 250).toISOString(),
      freshness: 'fresh',
      player: { id: 1, credits: 0 },
      units,
      unitCount: units.length,
      enemies: [{ playerId: 2, buildings, buildingCount, units: enemyUnits, unitCount: enemyUnits.length }],
    },
  } satisfies Feed;
}

test('live and replay maps flag low health before rounding and clear it on recovery or death', () => {
  const tracker = new MatchMapTracker();
  const replay = new ReplayBuilder();
  const cases = [
    [3049, 30, undefined],
    [3000, 30, true],
    [3049, 30, undefined],
    [1, 1, true],
    [0, 0, undefined],
    [undefined, undefined, undefined],
  ] as const;
  for (const [i, [current, percent, lowHealth]] of cases.entries()) {
    const health = current === undefined ? undefined : { current, max: 10000 };
    const tank = { name: 'Tank', typeId: 'tank', position: yard.position, health };
    const [marker] = tracker.receive(mapFeed(i + 1, [], { units: [tank] })).markers;
    assert.deepEqual([marker.healthPercent, marker.lowHealth], [percent, lowHealth]);
    replay.add({
      ...emptySnapshot('one', i + 1),
      observedUnits: [{ ...tank, ownership: 'local', contained: false }],
    });
    const [position] = replay.battles[0].samples[i].positions;
    assert.deepEqual(position.slice(3), lowHealth ? [percent, true] : [percent ?? null]);
  }
});

test('low health marks allies and visible enemies but skips passengers and buildings', () => {
  const health = { current: 20, max: 100 };
  const tank = { name: 'Tank', typeId: 'tank', position: yard.position, health };
  const feed = mapFeed(1, [{ ...yard, health }], {
    units: [{ ...tank, containment: 'transported' }],
    enemyUnits: (['visible', 'hidden', 'unknown'] as const).map(localVisibility => ({ ...tank, localVisibility })),
  });
  const allies = [{ player: { id: 3, credits: 0 }, unitCount: 1, units: [tank] }];
  const { markers } = new MatchMapTracker().receive({ ...feed, snapshot: { ...feed.snapshot, allies } });
  assert.deepEqual(
    markers.filter(m => m.lowHealth).map(m => m.side),
    ['ally', 'enemy'],
  );

  const replay = new ReplayBuilder();
  replay.add({
    ...emptySnapshot('one'),
    observedUnits: [
      { ...tank, ownership: 'local', contained: true },
      { ...tank, ownership: 'ally', contained: false },
      { ...tank, ownership: 'enemy', contained: false },
    ],
    buildings: [{ ...yard, health, ownership: 'enemy', constructionYard: true }],
  });
  const { positions } = replay.battles[0].samples[0];
  assert.deepEqual(
    positions.map(p => p.slice(3)),
    [[20, true], [20, true], [20]],
  );
});

test('map remembers only scouted buildings and freezes their last visible details until rediscovery', () => {
  const tracker = new MatchMapTracker();
  const unseen = (['hidden', 'unknown', undefined] as const).map((localVisibility, i) => ({
    ...yard,
    instanceId: String(i),
    localVisibility,
  }));
  assert.deepEqual(tracker.receive(mapFeed(1, unseen)).markers, []);
  const tank = { name: 'Tank', typeId: 'tank', position: yard.position, localVisibility: 'visible' as const };
  const first = mapFeed(2, [yard], { enemyUnits: [tank] });
  const visible = tracker.receive(first);
  assert.equal(visible.markers.length, 2);
  const building = visible.markers.find(m => m.kind === 'building')!;
  const moved = { ...yard, name: 'New yard', position: { x: 900, y: 400, z: 0 } };
  const hidden: MapBuilding = { ...moved, localVisibility: 'hidden', health: { current: 0, max: 500 } };
  const fog = tracker.receive(mapFeed(3, [hidden], { enemyUnits: [{ ...tank, localVisibility: 'hidden' }] }));
  assert.deepEqual(fog.markers, [{ ...building, side: 'remembered', lastSeenAt: first.snapshot.capturedAt }]);
  assert.equal(fog.remembered, 1);
  assert.equal(fog.buildings + fog.units, 0);
  assert.deepEqual(tracker.receive(mapFeed(4, [])).markers, fog.markers);
  const seen = mapFeed(5, [moved]);
  const updated = tracker.receive(seen).markers;
  assert.deepEqual(updated, [{ ...building, name: moved.name, position: moved.position }]);
  assert.deepEqual(tracker.receive(mapFeed(6, [])).markers, [
    { ...updated[0], side: 'remembered', lastSeenAt: seen.snapshot.capturedAt },
  ]);
});

test('map replaces anonymous sightings at the same site and forgets a visibly destroyed building', () => {
  const tracker = new MatchMapTracker();
  tracker.receive(mapFeed(1, [{ ...yard, instanceId: undefined }]));
  assert.equal(tracker.receive(mapFeed(2, [])).markers[0].side, 'remembered');
  const replacement = { ...yard, name: 'Plant', typeId: 'plant', instanceId: 'new' };
  const rebuilt = tracker.receive(mapFeed(3, [replacement]));
  assert.deepEqual(
    rebuilt.markers.map(m => m.name),
    ['Plant'],
  );
  assert.deepEqual(tracker.receive(mapFeed(4, [{ ...replacement, health: { current: 0, max: 500 } }])).markers, []);
  assert.deepEqual(tracker.receive(mapFeed(5, [])).markers, []);
});

test('map hides stale markers and isolates sightings across disconnects, menu and match changes', () => {
  const first = mapFeed(1, [yard]);
  const tracker = new MatchMapTracker();
  tracker.receive(first);
  const stale = tracker.receive({
    ...first,
    snapshot: { ...first.snapshot, freshness: 'stale' },
    status: { ...first.status, snapshotState: 'stale' },
  });
  assert.deepEqual(stale.markers, []);
  const transitions: Feed[] = [
    { connection: 'disconnected' },
    { ...first, snapshot: null, status: { ...first.status, matchId: null, gamePhase: 'menu' } },
    mapFeed(1, [], { matchId: 'two' }),
  ];
  for (const transition of transitions) {
    const map = new MatchMapTracker();
    map.receive(first);
    assert.deepEqual(map.receive(transition).markers, []);
    assert.deepEqual(map.receive(mapFeed(2, [])).markers, []);
  }
});

test('map clears a missing site only after one continuous second of close scouting with complete data', () => {
  const tracker = new MatchMapTracker();
  tracker.receive(mapFeed(1, [yard]));
  const scout = { typeId: 'dog', name: 'Dog', position: yard.position };
  const remembered = (sequence: number, buildingCount = 0, units = [scout]) =>
    tracker.receive(mapFeed(sequence, [], { units, buildingCount })).markers.some(m => m.side === 'remembered');
  for (let i = 2; i <= 6; i++) {
    const frame = mapFeed(i, [{ ...yard, localVisibility: 'hidden' }], { units: [scout] });
    assert.equal(tracker.receive(frame).remembered, 1);
  }
  for (let i = 7; i <= 11; i++) assert.ok(remembered(i, 1));
  for (let i = 12; i <= 15; i++) assert.ok(remembered(i));
  assert.ok(remembered(16, 0, [{ ...scout, position: { ...yard.position, x: 1200 } }]));
  for (let i = 17; i <= 20; i++) assert.ok(remembered(i));
  assert.equal(remembered(21), false);
});

test('desktop benchmarks run without a destination and the full report can be saved and reopened', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-versions-'));
  t.after(() => rm(dir, { recursive: true }));
  const metadata = join(dir, 'robots.json');
  const a = join(dir, 'candidate.cjs'),
    b = join(dir, 'baseline.cjs');
  const script = 'module.exports = class { static apiVersion = 2; onStep() {} }';
  await writeFile(a, scriptHeader('candidate.cjs') + script);
  await writeFile(b, scriptHeader('baseline.cjs') + script);
  const buildLibrary = () =>
    new LocalBotLibrary(
      metadata,
      resolve('dist/main'),
      () => {},
      () => {},
      () => {},
    );
  const library = buildLibrary();
  t.after(() => library.close());
  assert.ok((await library.add('script', a)).ok);
  const candidate = library.state.selectedId!;
  assert.ok((await library.run({ type: 'label-version', id: candidate, label: '新开局' })).ok);
  assert.ok((await library.add('script', b)).ok);
  const baseline = library.state.selectedId!;
  const reopened = buildLibrary();
  t.after(() => reopened.close());
  await reopened.load();
  assert.equal(reopened.state.items.find(item => item.id === candidate)?.versionLabel, '新开局');
  const published = { apiVersion: 2, id: 'demo.baseline', name: '原版', description: '对照组', version: '1.0.0' };
  await writeFile(b, metadataBanner(published) + '\n' + script);
  const drafts = t.mock.method(BenchmarkDraft, 'create');
  const before = await readdir(dir);
  const result = await library.run({ type: 'benchmark', id: candidate, baseline, preset: 'smoke' });
  assert.ok(result.ok && result.reportId && result.report);
  assert.equal(result.file, undefined);
  assert.deepEqual(await readdir(dir), before);
  assert.equal(result.report.candidate.games, 3);
  assert.equal(result.report.baseline?.games, 3);
  assert.equal(result.report.comparison?.changed, 0);
  const draft = await drafts.mock.calls[0].result!;
  const files = await readdir(draft.directory);
  assert.ok(files.includes('report.md') && files.includes('games.jsonl') && files.includes('suite.json'));
  assert.ok(files.some(name => name.startsWith('candidate-') && name.endsWith('.jsonl')));
  assert.ok(files.some(name => name.startsWith('baseline-') && name.endsWith('.jsonl')));
  const save = { type: 'save-benchmark', reportId: result.reportId } as const;
  assert.equal((await library.run({ ...save, reportId: 'stale' }, dir)).ok, false);
  assert.equal((await library.run(save, draft.directory)).ok, false);
  assert.equal((await library.run(save, a)).ok, false);
  const saved = await library.run(save, dir);
  assert.ok(saved.ok && saved.file);
  assert.deepEqual(await readdir(dirname(saved.file)), files);
  await assert.rejects(readdir(dirname(draft.directory)), { code: 'ENOENT' });
  assert.equal((await library.run(save, dir)).ok, false);
  const report = await readBenchmarkReport(saved.file);
  assert.equal(report.versions?.candidate, 'candidate.cjs v1.0.0 · 新开局');
  assert.equal(report.versions?.baseline, '原版 v1.0.0');
  assert.deepEqual(report.scenarios, JSON.parse(JSON.stringify(result.report.scenarios)));
  assert.equal(library.state.benchmark, undefined);
  assert.equal(library.offline, false);
});

test('stopping a benchmark keeps partial results and unsaved files are cleared on replacement or exit', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-stop-'));
  t.after(() => rm(dir, { recursive: true }));
  const drafts = t.mock.method(BenchmarkDraft, 'create');
  const library = new LocalBotLibrary(
    join(dir, 'robots.json'),
    resolve('dist/main'),
    () => {},
    () => {},
    state => {
      if (state.benchmark?.completed === 1) void library.run({ type: 'cancel-benchmark' });
    },
  );
  t.after(() => library.close());
  const request = { type: 'benchmark', id: 'hello-bot', preset: 'smoke' } as const;
  const first = await library.run(request);
  assert.ok(first.ok && first.reportId && first.report?.cancelled);
  assert.equal(first.report.candidate.games, 1);
  const second = await library.run(request);
  assert.ok(second.ok && second.reportId && second.report?.cancelled);
  assert.notEqual(first.reportId, second.reportId);
  const root = async (i: number) => dirname((await drafts.mock.calls[i].result!).directory);
  await assert.rejects(readdir(await root(0)), { code: 'ENOENT' });
  assert.equal((await library.run({ type: 'save-benchmark', reportId: first.reportId }, dir)).ok, false);
  await library.close();
  await assert.rejects(readdir(await root(1)), { code: 'ENOENT' });
});

test('native hang saves one incident with poll, resources and correlated command updates', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-diagnostics-'));
  t.after(() => rm(dir, { recursive: true }));
  let now = 10_000;
  const diagnostics = new MatchDiagnostics(join(dir, 'incidents'), 'test', () => now);
  const feed: Feed = {
    connection: 'connected',
    sound: null,
    snapshotReason: null,
    status: {
      source: 'native',
      gameBuild: 'build',
      buildSupport: 'supported',
      gamePhase: 'in_match',
      snapshotState: 'fresh',
      matchId: 'match',
      captureHealth: {
        pid: 17,
        window: 'responsive',
        capture: 'observed',
        pollMs: 12,
        metricsAtMs: now,
        cpuTimeMs: 400,
        workingSetBytes: 1048576,
      },
    },
    snapshot: {
      matchId: 'match',
      sequence: 17,
      capturedAt: new Date(now - 120).toISOString(),
      freshness: 'fresh',
      player: { id: 1, credits: 0 },
      unitCount: 0,
      units: [],
    },
  };
  diagnostics.observe(feed, 16);
  const command = { id: 3, createdAt: now, matchId: 'match', source: 'agent', target: 'unit', action: '移动' } as const;
  diagnostics.command({ ...command, state: 'sending' });
  diagnostics.command({ ...command, state: 'confirmed' });
  now += 5000;
  diagnostics.observe(
    {
      ...feed,
      snapshot: { ...feed.snapshot!, freshness: 'stale' },
      status: {
        ...feed.status,
        snapshotState: 'stale',
        captureHealth: {
          ...feed.status.captureHealth!,
          window: 'unresponsive',
          capture: 'window_unresponsive',
          metricsAtMs: now,
          cpuTimeMs: 1400,
        },
      },
    },
    17,
  );
  await diagnostics.flush();
  const incidents = await readdir(join(dir, 'incidents'));
  assert.equal(incidents.length, 1);
  const incident = JSON.parse(await readFile(join(dir, 'incidents', incidents[0]), 'utf8'));
  assert.equal(incident.reason, 'window_unresponsive');
  assert.deepEqual(
    incident.timeline
      .filter((row: { type: string }) => row.type === 'command')
      .map((row: { id: number; sequence: number; state: string }) => [row.id, row.sequence, row.state]),
    [
      [3, 17, 'sending'],
      [3, 17, 'confirmed'],
    ],
  );
  assert.equal(incident.resources.at(-1).gameCpuPercent, 20);
  diagnostics.observe({ ...feed, status: { ...feed.status, gamePhase: 'menu', matchId: null }, snapshot: null });
  const manual = join(dir, 'manual.json');
  await diagnostics.export(manual);
  assert.equal(JSON.parse(await readFile(manual, 'utf8')).reason, 'manual');
  await assert.rejects(diagnostics.export(manual), /EEXIST/);
});
