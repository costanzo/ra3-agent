import { botBanner } from './fixtures';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { placementCandidates, validTerrain } from '@ra3-agent/sdk';
import { catalogVersion } from '../../sdk/src/catalog';
import { metadataBanner } from '../../scripts/bot-metadata.mjs';
import { layout, parseSuite } from '../../runtime/src/bot/scenario-config';
import { runMatch } from '../../runtime/src/bot/scenario';
import { replay } from '../../runtime/src/bot/replay';
import type { Recording, Step } from '../../runtime/src/bot/protocol';
import { benchmark } from '../../runtime/src/bot/benchmark';

const entry = resolve('examples/allied-baseline/dist/bot.cjs');
const suite = { seed: 123, repeat: 1, cases: [{ name: 'case', map: 'plain', spawn: 1, credits: 3500, frames: 150 }] };
const config = parseSuite(suite).cases[0];

test('SDK CLI uses the shared home only for implicit destinations', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-home-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = join(dir, '用户目录');
  const run = (...args: string[]) =>
    promisify(execFile)(process.execPath, [resolve('sdk/dist/cli.cjs'), ...args], {
      env: { ...process.env, RA3_AGENT_HOME: home },
    });
  assert.equal((await run('--print-home')).stdout.trim(), home);
  const file = join(dir, 'suite.json');
  await writeFile(file, JSON.stringify(suite));
  const result = await run(entry, '--benchmark', file);
  const { directory } = JSON.parse(result.stdout);
  assert.ok(directory.startsWith(join(home, 'reports', 'benchmark-')));
  const bot = JSON.parse(await readFile('examples/allied-baseline/bot.json', 'utf8'));
  const [candidate] = JSON.parse(await readFile(join(directory, 'report.json'), 'utf8')).bots;
  assert.equal(candidate.label, `${bot.name} v${bot.version}`);
  assert.equal(candidate.entry, entry);
  assert.equal(candidate.metadata.id, bot.id);
  assert.ok((await readFile(join(directory, 'report.md'), 'utf8')).includes(candidate.label));
  await run(entry, '--simulate');
  const recordings = join(home, 'recordings');
  assert.match((await readdir(recordings))[0], /^simulate-\d+\.jsonl$/);
  await run(entry, '--simulate', join(dir, 'explicit.jsonl'));
  assert.equal((await readdir(recordings)).length, 1);
  assert.ok((await readFile(join(dir, 'explicit.jsonl'), 'utf8')).includes('snapshot'));
});

test('SDK CLI rejects an incompatible metadata declaration before executing or creating output', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-meta-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'renamed.cjs');
  const banner = metadataBanner({
    id: 'test.newer',
    name: '新版',
    description: 'API 检查',
    version: '1.0.0',
    apiVersion: 1,
  });
  await writeFile(file, banner + '\nthrow Error("should not run")');
  await assert.rejects(
    promisify(execFile)(process.execPath, [resolve('sdk/dist/cli.cjs'), file, '--simulate', join(dir, 'out.jsonl')]),
    /新版 v1\.0\.0 需要 Bot API v1/,
  );
  const configPath = join(dir, 'suite.json');
  await writeFile(configPath, JSON.stringify(suite));
  await assert.rejects(benchmark(entry, configPath, join(dir, 'result'), file), /需要 Bot API v1/);
  assert.deepEqual((await readdir(dir)).sort(), ['renamed.cjs', 'suite.json']);
});

test('rejects impossible event schedules, unknown settings and unbounded workloads', () => {
  for (const override of [
    { repeat: 0 },
    { seed: 0.5 },
    { cases: [] },
    { extras: true },
    { cases: [...suite.cases, ...suite.cases] },
    { repeat: 1000, cases: [{ ...config, frames: 100000 }] },
  ]) {
    assert.throws(() => parseSuite({ ...suite, ...override }));
  }
  for (const bad of [
    { income: -1 },
    { map: 'other' },
    { spawn: 0 },
    { frames: 2.5 },
    { events: [{ at: 1, kind: 'gap' }] },
    {
      events: [
        { at: 2, kind: 'gap' },
        { at: 3, kind: 'units' },
      ],
    },
    { events: [{ at: 149, kind: 'gap' }] },
  ]) {
    assert.throws(() => parseSuite({ ...suite, cases: [{ ...config, ...bad }] }));
  }
});

test('all layouts guarantee two legal mine sites per spawn, including the three failing ridge seeds', () => {
  for (const map of ['plain', 'coast', 'ridge'] as const) {
    for (const spawn of [1, 2] as const) {
      for (let seed = 20261213; seed < 20261313; seed++) {
        const { origin, terrain } = layout({ ...config, map, spawn }, seed);
        assert.ok(validTerrain(terrain));
        const sites = placementCandidates({ terrain, buildings: [], structures: [], enemies: [] }, origin, 'refinery');
        assert.equal(sites.filter(s => !s.reason).length, 2, [map, spawn, seed].join('/'));
      }
    }
  }
  assert.deepEqual(layout(config, 1), layout(config, 1));
  assert.notDeepEqual(layout(config, 1), layout(config, 2));
});

test('seeded shocks exercise the Bot, preserve identity and replay with late confirmations', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-events-'));
  t.after(() => rm(dir, { recursive: true }));
  const rows: Recording[] = [];
  const events = [
    { at: 2, kind: 'timeout' },
    { at: 50, kind: 'gap' },
    { at: 120, kind: 'power' },
    { at: 170, kind: 'units' },
    { at: 200, kind: 'cash' },
    { at: 215, kind: 'refinery' },
  ] as const;
  const result = await runMatch(entry, 'smoke', {
    seed: 20261216,
    config: { ...config, map: 'ridge', frames: 310, events: [...events] },
    write: row => rows.push(row),
  });
  assert.equal(result.outcome, 'goal_met');
  assert.equal(result.events.length, 6);
  assert.ok(result.events.every(e => e.recoveredAt && e.recoveredAt > e.at));
  const steps = rows.filter((r): r is Step => !('type' in r));
  assert.equal(steps.length, 307);
  assert.deepEqual(
    steps.flatMap(step => step.catalogVersion ?? []),
    [catalogVersion],
  );
  assert.deepEqual(
    rows.flatMap(row => ('botCatalogHash' in row ? [row.botCatalogHash] : [])),
    [catalogVersion.contentHash],
  );
  assert.equal(steps.find(r => r.resetEvents)?.snapshot.sequence, 53);
  const feedback = steps.flatMap(r => r.results);
  const delayed = feedback.find(r => r.status === 'unknown');
  assert.ok(delayed && feedback.some(r => r.id === delayed.id && r.status === 'confirmed'));
  const frame = (sequence: number) => steps.find(r => r.snapshot.sequence === sequence)!.snapshot;
  assert.equal(frame(120).economy.power?.generated, 0);
  assert.equal(frame(120).producers[0].id, frame(119).producers[0].id);
  assert.equal(frame(170).units.length, frame(169).units.length - 3);
  assert.equal(frame(200).economy.credits, 0);
  assert.equal(frame(215).structures.filter(b => b.kind === 'refinery').length, 1);
  const file = join(dir, 'record.jsonl');
  await writeFile(file, rows.map(r => JSON.stringify(r)).join('\n'));
  let matches = 0;
  await replay(entry, file, frame => {
    if (frame.matchesRecording) matches++;
  });
  assert.equal(matches, steps.length);
});

test('comparison is paired and deterministic, records progress and never overwrites an existing report', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-pairs-'));
  t.after(() => rm(dir, { recursive: true }));
  const configPath = join(dir, 'suite.json');
  const output = join(dir, 'result');
  await writeFile(configPath, JSON.stringify({ ...suite, repeat: 2, recordFirst: true }));
  const result = await benchmark(entry, configPath, output, entry, { compareLabel: '本地 | 对照' });
  assert.ok(result.passed);
  assert.equal(result.candidate.games, 2);
  assert.equal(result.candidate.decisionMs.samples, 300);
  assert.ok(result.candidate.workerPeakBytes > 0);
  const report = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
  assert.equal(report.bots[1].label, '本地 | 对照');
  assert.equal(report.bots[1].metadata.id, report.bots[0].metadata.id);
  assert.ok((await readFile(join(output, 'report.md'), 'utf8')).includes('本地 \\| 对照'));
  assert.equal(report.comparison.changed, 0);
  const lines = (await readFile(join(output, 'games.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  assert.deepEqual(
    lines.map(row => row.seed),
    [123, 123, 124, 124],
  );
  assert.equal(lines.filter(row => row.recording).length, 2);
  await assert.rejects(benchmark(entry, configPath, output), /EEXIST/);
});

test('stopping a batch preserves the completed games and marks the report cancelled', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-cancel-'));
  t.after(() => rm(dir, { recursive: true }));
  const configPath = join(dir, 'suite.json');
  await writeFile(configPath, JSON.stringify({ ...suite, repeat: 2 }));
  const controller = new AbortController();
  const result = await benchmark(entry, configPath, join(dir, 'result'), undefined, {
    signal: controller.signal,
    progress: completed => {
      if (completed === 1) controller.abort();
    },
  });
  assert.equal(result.report.cancelled, true);
  assert.equal(result.passed, false);
  assert.equal(result.candidate.passed, 1);
  assert.equal(result.candidate.errors, 0);
});

test('a failing cleanup is recorded, the next Bot starts fresh, CLI fails without touching live mode', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-failure-'));
  t.after(() => rm(dir, { recursive: true }));
  const configPath = join(dir, 'suite.json'),
    broken = join(dir, 'bot.cjs'),
    output = join(dir, 'result');
  await writeFile(configPath, JSON.stringify({ ...suite, repeat: 2 }));
  await writeFile(
    broken,
    botBanner +
      `module.exports = class {
    static apiVersion = 2
    onStart({matchId}) { this.id = matchId }
    onStep() {}
    onEnd() { if (this.id === 'case-123') throw new Error('cleanup-failed') }
  }`,
  );
  const command = (...flags: string[]) =>
    promisify(execFile)(process.execPath, [
      resolve('sdk/dist/cli.cjs'),
      broken,
      '--benchmark',
      configPath,
      '--report',
      output,
      ...flags,
    ]);
  await assert.rejects(command('--control'), /仅支持离线/);
  await assert.rejects(command('--compare', entry), { code: 1 });
  const report = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
  assert.equal(report.bots[0].label, 'Test v1.0.0');
  assert.equal(report.bots[0].metadata.apiVersion, 2);
  assert.equal(report.candidate.errors, 1);
  assert.equal(report.candidate.missed, 1);
  assert.equal(report.comparison.regressions, 2);
  assert.match(await readFile(join(output, 'games.jsonl'), 'utf8'), /cleanup-failed/);
});
