import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createBot, templates } from '../../../../scripts/bot-kit.mjs';
import { collect, draw, measure } from '../../../../packages/sdk/src/debug';
import type { Snapshot as BotSnapshot } from '../../../../packages/sdk/src';
import { overlays } from '../renderer/lib/map-diagnostics';
import type { Snapshot } from '../feed';
import { openCode, upgrade, versions } from './bot-versions';
import { projectEntry, runNpm } from './bot-project';
import { Recorder, review } from './bot-recording';

const kit = resolve('dist/kit');
process.env.npm_config_offline = 'true';
const npm = (root: string, task: 'install' | 'build') => runNpm(root, task, console.log).result;

test('five standalone templates, offline installation, migration, replay and recovery', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'ra3-workbench-'));
  t.after(() => rm(temp, { recursive: true }));
  for (const template of templates) {
    const root = join(temp, '测试 ' + template);
    await createBot(kit, root, template);
    const source = join(root, 'src/bot.ts');
    const original = await readFile(source, 'utf8');
    assert.doesNotMatch(original, /from ['"](?!@ra3-agent\/sdk['"])/);
    await assert.rejects(createBot(kit, root, template), /已存在/);
    assert.equal(await readFile(source, 'utf8'), original);
    await npm(root, 'install');
    await npm(root, 'build');
    const entry = await projectEntry(root);
    assert.equal((await versions(root, kit)).upgradable, false);
    if (template !== 'allied-baseline') continue;
    await assert.rejects(openCode(root, join(temp, 'no-editor')), /VS Code/);

    const pkg = join(root, 'package.json');
    const lock = join(root, 'package-lock.json');
    const oldLock = await readFile(lock, 'utf8');
    const manifest = JSON.parse(await readFile(pkg, 'utf8'));
    manifest.ra3Bot.apiVersion = 99;
    await writeFile(pkg, JSON.stringify(manifest));
    assert.equal((await versions(root, kit)).compatible, false);
    manifest.ra3Bot.apiVersion = 1;
    manifest.dependencies['@ra3-agent/sdk'] = 'file:vendor/old.tgz';
    const old = JSON.stringify(manifest);
    await writeFile(pkg, old);
    assert.equal((await versions(root, kit)).upgradable, true);
    await assert.rejects(upgrade(root, kit, async () => {
      await writeFile(lock, 'broken');
      throw new Error('install failed');
    }), /已恢复/);
    assert.equal(await readFile(pkg, 'utf8'), old);
    assert.equal(await readFile(lock, 'utf8'), oldLock);
    await npm(root, 'build');
    await upgrade(root, kit, () => npm(root, 'install'));
    assert.equal((await versions(root, kit)).upgradable, false);
    assert.equal(await readFile(source, 'utf8'), original);
    await npm(root, 'build');

    const file = join(temp, 'demo.jsonl');
    const { frames, summary } = await review(entry, file, root, true);
    assert.equal(frames.length, 200);
    assert.ok(frames.every(row => row.matchesRecording));
    assert.match(summary!, /达到目标.*达到目标/);
    assert.ok(frames.some(row => row.timings?.some(t => t.kind === 'manager' && t.name === 'squad')));
    assert.ok(frames.some(row => row.timings?.some(t => t.kind === 'behavior' && t.name === 'economy')));
    const recorder = new Recorder(() => {});
    assert.throws(() => recorder.start(file), /EEXIST/);
    const broken = join(temp, 'bad.jsonl');
    await writeFile(broken, '\n{bad');
    await assert.rejects(review(entry, broken, root, false), /第 2 行/);

    const runner = join(root, 'node_modules/@ra3-agent/runner/dist/cli.cjs');
    const run = (args: string[]) => promisify(execFile)(process.execPath, [runner, entry, ...args], { cwd: root, maxBuffer: 8_000_000 });
    const cli = await run(['--replay', file]);
    assert.equal(cli.stdout.trim().split('\n').filter(line => JSON.parse(line).matchesRecording).length, 200);
    const faults = join(temp, 'faults.jsonl');
    const result = await run(['--simulate', faults, '--faults']);
    assert.deepEqual(JSON.parse(result.stdout).map((game: { outcome: string }) => game.outcome), ['interrupted', 'goal_met']);
    const recovered = await review(entry, faults, root, false);
    assert.equal(recovered.frames.length, 198);
    assert.ok(recovered.frames.some(row => row.feedback.some(f => f.reason === 'observation_timeout')));
    assert.ok(recovered.frames.every(row => row.matchesRecording));
    assert.equal(recovered.frames.find(row => row.matchId === 'demo-2')?.sequence, 1);
    await assert.rejects(run(['--simulate', faults, '--control']), /离线决策/);
  }
});

test('standalone Runner handles legacy Bot and recording, API mismatch and offline suite without Electron', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-sdk-'));
  t.after(() => rm(dir, { recursive: true }));
  const root = join(dir, '独立 Bot');
  await createBot(kit, root, 'allied-baseline');
  const legacy = join(root, 'src/legacy.ts');
  await writeFile(legacy, `import { Bot, type Snapshot } from '@ra3-agent/sdk';
    export default class Legacy extends Bot {
      onStep(snapshot: Snapshot) {
        const first = snapshot.units[0];
        if (first) return { type: 'hold_ground' as const, unitId: first.id };
      }
    }`);
  await npm(root, 'install');
  await npm(root, 'build');
  const runner = join(root, 'node_modules/@ra3-agent/runner/dist/cli.cjs');
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [runner, ...args], { cwd: root });
  const recording = join(root, 'old.jsonl');
  const counts = { peacekeeper: 0, javelin: 0 };
  const snapshot: BotSnapshot = {
    matchId: 'old', sequence: 1, capturedAt: 250, mode: 'observe',
    capabilities: { canControl: true, canTrain: false, canBuild: false },
    units: [{ id: 'first', kind: 'peacekeeper', position: { x: 1, y: 2 }, available: true }],
    buildings: [], observedUnits: [], enemies: [], producers: [], yards: [], structures: [],
    economy: { credits: null, remainingQueueCost: 0, complete: false, owned: counts, queued: counts },
  };
  await writeFile(recording, JSON.stringify({ snapshot, results: [] }));
  const replayed = await run('dist/legacy.js', '--replay', recording);
  assert.deepEqual(JSON.parse(replayed.stdout).actions, [{ type: 'hold_ground', unitId: 'first' }]);
  await writeFile(join(root, 'incompatible.cjs'), 'module.exports = class { static apiVersion = 99; onStep() {} }');
  await assert.rejects(run('incompatible.cjs', '--replay', recording), /SDK v1/);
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
    matchId: 'one', sequence: 2, capturedAt: new Date(500).toISOString(), freshness: 'fresh',
    player: { id: 1, credits: 500 }, unitCount: 0, units: [],
    enemies: [{ playerId: 2, unitCount: 3, units: (['hidden', 'unknown', 'visible'] as const).map(localVisibility => ({
      typeId: 'tank', name: 'Tank', position: { x: 25, y: 0, z: 0 }, localVisibility,
    })) }],
  };
  const trace = { matchId: 'one', sequence: 2, validatedAt: 100, validatedSequence: 2, mode: 'observe' as const,
    elapsedMs: 0, candidates: [], drawings: [{ type: 'text' as const, at: { x: 1, y: 2 }, text: 'test' }] };
  const layers = { threats: true, resources: true, sdk: true, tasks: true };
  assert.equal(overlays(snapshot, undefined, layers, trace).length, 2);
  assert.equal(overlays(snapshot, undefined, layers, { ...trace, matchId: 'old' }).length, 1);
  assert.equal(overlays(snapshot, undefined, { ...layers, sdk: false, threats: false }, trace).length, 0);
  assert.equal(overlays({ ...snapshot, freshness: 'stale' }, undefined, layers, trace).length, 0);
});
