import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os, { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { agentHome, appPaths } from '../../../../scripts/app-paths.mjs';
import { desktopHome } from './app-home';
import { LocalBotLibrary } from './bot-library';
import { MatchHistory } from './match-history';
import { claimDesktop } from './single-instance';
import type { App } from 'electron';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-home-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const json = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const library = (file: string) =>
  new LocalBotLibrary(
    file,
    __dirname,
    () => assert.fail('unexpected activation'),
    () => {},
    () => {},
  );

test('a new home creates the working directories and only an empty settings file', async t => {
  const dir = await fixture(t);
  const paths = await desktopHome(join(dir, '用户 目录'));
  assert.deepEqual(await readdir(paths.config), ['settings.json']);
  assert.deepEqual(await json(paths.settings), {});
  assert.equal(paths.matches, join(paths.root, 'history', 'matches.json'));
  assert.deepEqual(await readdir(paths.history), []);
  for (const path of [paths.bots, paths.recordings, paths.reports, paths.diagnostics, paths.logs, paths.cache]) {
    assert.ok((await stat(path)).isDirectory());
  }
});

const match = (id: string) => ({
  id,
  bot: '盟军',
  map: '无限岛',
  source: 'native',
  started: 123,
  elapsed: 10,
  interrupted: false,
});
const clip = {
  file: 'record-1798199076728-c069ed02-5efb-4cff-9c5f-496968c1dff9.jsonl',
  matchId: 'a',
  botId: 'test',
  started: 123,
};

test('对战列表只读取当前归档，删除后重启仍为空', async t => {
  const { matches } = await desktopHome(await fixture(t));
  const rows = [
    { ...match('a'), clips: [clip] },
    { ...match('b'), bot: '手动对局' },
  ];
  await writeFile(matches, JSON.stringify(rows));
  const history = new MatchHistory(matches);
  assert.deepEqual(await history.load(), rows);
  assert.deepEqual(await history.prepareDeletion(rows).remove(), []);
  assert.deepEqual(await json(matches), []);
  assert.deepEqual(await new MatchHistory(matches).load(), []);
});

test('连续归档和重连按顺序写入', async t => {
  const { matches } = await desktopHome(await fixture(t));
  const history = new MatchHistory(matches);
  const calls = [
    history.load(),
    history.archive({ ...match('a'), interrupted: true, clips: [clip] }),
    history.archive(match('b')),
    history.archive({ ...match('a'), bot: '手动对局' }),
  ];
  await history.flush();
  assert.deepEqual((await Promise.all(calls))[0], []);
  assert.deepEqual(await json(matches), [{ ...match('a'), elapsed: 20, interrupted: true, clips: [clip] }, match('b')]);
  await assert.rejects(history.archive({ ...match('a'), clips: [{ ...clip, file: '../' + clip.file }] }));
  await assert.rejects(history.archive({ ...match('b'), clips: [clip] }));
  await Promise.all(Array.from({ length: 32 }, (_, i) => history.archive(match('row' + i))));
  const rows = await json(matches);
  assert.equal(rows.length, 30);
  assert.deepEqual(rows[0], match('row31'));
  assert.deepEqual(rows.at(-1), match('row2'));
});

test('旧版或损坏的历史文件禁止覆盖', async t => {
  const { matches } = await desktopHome(await fixture(t));
  const history = new MatchHistory(matches);
  assert.deepEqual(await history.load(), []);
  await assert.rejects(stat(matches), { code: 'ENOENT' });
  for (const bad of [
    JSON.stringify([{ ...match('a'), events: [] }]),
    '{',
    '{}',
    '[null]',
    JSON.stringify([match('a'), match('a')]),
    JSON.stringify([match('a'), {}]),
  ]) {
    await writeFile(matches, bad);
    await assert.rejects(history.load(), /matches\.json/);
    await assert.rejects(history.archive(match('b')));
    assert.equal(await readFile(matches, 'utf8'), bad);
  }
});

test('确认期间新增记录保留，重连改写的记录和其他窗口保存的文件不可误删', async t => {
  const { matches } = await desktopHome(await fixture(t));
  const first = new MatchHistory(matches);
  const second = new MatchHistory(matches);
  const row = { ...match('a'), clips: [clip] };
  await first.load();
  await first.archive(row);
  const other = await second.load();
  const stale = second.prepareDeletion(other);
  const plan = first.prepareDeletion([row]);
  assert.deepEqual(plan.files, [clip.file]);
  assert.throws(() => first.prepareDeletion([{ ...row, elapsed: 42 }]));
  await first.archive(match('b'));
  await assert.rejects(
    stale.remove(async () => assert.fail('不能回收')),
    /其他窗口/,
  );
  await assert.rejects(
    plan.remove(async () => {
      throw new Error('回收失败');
    }),
    /回收失败/,
  );
  assert.deepEqual(await json(matches), [match('b'), row]);
  const changed = first.prepareDeletion([match('b')]);
  await first.archive(match('b'));
  await assert.rejects(changed.remove(), /已变化/);
  await first.archive({ ...match('c'), clips: [{ ...clip, file: clip.file + '.br', matchId: 'c' }] });
  await plan.remove(async () => assert.fail('共享文件不能回收'));
  assert.deepEqual(
    (await json(matches)).map((item: { id: string }) => item.id),
    ['c', 'b'],
  );
});

test('a home reads robot preferences only from its config directory', async t => {
  const root = await fixture(t);
  const outside = join(root, 'robots.json');
  const contents = JSON.stringify({ selectedId: 'hello-bot', items: [] });
  await writeFile(outside, contents);
  const paths = await desktopHome(root);
  const bots = library(paths.robots);
  t.after(() => bots.close());
  await bots.load();
  assert.equal(bots.state.selectedId, 'allied-baseline');
  assert.deepEqual(await readdir(paths.config), ['settings.json']);
  assert.equal(await readFile(outside, 'utf8'), contents);
});

test('existing preferences survive startup and conflicting saves leave both disk and selection intact', async t => {
  const paths = await desktopHome(await fixture(t));
  await writeFile(paths.robots, JSON.stringify({ selectedId: 'hello-bot', items: [] }));
  await desktopHome(paths.root);
  const first = library(paths.robots);
  const second = library(paths.robots);
  await Promise.all([first.load(), second.load()]);
  assert.equal(first.state.selectedId, 'hello-bot');
  assert.ok((await first.run({ type: 'select', id: 'allied-infantry-rush' })).ok);
  assert.equal((await second.run({ type: 'select', id: 'allied-baseline' })).ok, false);
  assert.equal(second.state.selectedId, 'hello-bot');
  assert.equal((await json(paths.robots)).selectedId, 'allied-infantry-rush');
  assert.ok(!(await readdir(paths.config)).some(file => file.endsWith('.tmp')));
  first.close();
  second.close();
});

test('a damaged robot list stays untouched until a repaired file is loaded', async t => {
  const dir = await fixture(t);
  const path = join(dir, 'robots.json');
  const script = join(dir, 'candidate.cjs');
  await writeFile(script, '');
  const item = { id: 'candidate', kind: 'script', path: script, name: 'Test', autoReload: true, versionLabel: 'A' };
  const valid = JSON.stringify({ items: [item], selectedId: item.id });
  for (const corrupt of [
    valid.slice(0, -1) + ',}',
    'null',
    '{}',
    JSON.stringify({ items: [item], selectedId: 42 }),
    JSON.stringify({ items: [item, item], selectedId: item.id }),
    JSON.stringify({ items: [item, { ...item, id: 'second', autoReload: 1 }], selectedId: item.id }),
  ]) {
    await writeFile(path, corrupt);
    const bots = library(path);
    t.after(() => bots.close());
    await assert.rejects(bots.load(), error => error instanceof Error && error.message.includes(path));
    assert.equal((await bots.run({ type: 'select', id: 'hello-bot' })).ok, false);
    assert.equal((await bots.add('script', script)).ok, false);
    await assert.rejects(bots.create(join(dir, 'new-project'), 'hello-bot'), /robots\.json/);
    await assert.rejects(stat(join(dir, 'new-project')), { code: 'ENOENT' });
    assert.equal(await readFile(path, 'utf8'), corrupt);
    await writeFile(path, valid);
    await bots.load();
    assert.equal(bots.state.selectedId, item.id);
    assert.ok((await bots.run({ type: 'select', id: 'hello-bot' })).ok);
    assert.equal((await json(path)).items[0].versionLabel, 'A');
  }
});

test('桌面锁保留默认 Electron 配置，按实际用户目录区分隔离实例', async t => {
  const dir = await realpath(await fixture(t));
  t.mock.method(os, 'homedir', () => dir);
  const home = join(dir, '.ra3-agent');
  const profile = join(dir, 'RA3 Agent');
  const isolated = join(dir, '隔离 目录');
  const previous = process.env.RA3_AGENT_HOME;
  t.after(() => {
    if (previous === undefined) delete process.env.RA3_AGENT_HOME;
    else process.env.RA3_AGENT_HOME = previous;
  });
  const locks = new Set<string>();
  function launch(explicit?: string) {
    let userData = explicit ?? profile;
    return claimDesktop({
      commandLine: { hasSwitch: name => name === 'user-data-dir' && !!explicit },
      getName: () => 'RA3 Agent',
      getPath: name => (name === 'userData' ? userData : dir),
      setPath: (name, path) => {
        assert.equal(name, 'userData');
        userData = path;
      },
      requestSingleInstanceLock: () => {
        if (locks.has(userData)) return false;
        locks.add(userData);
        return true;
      },
    } as App);
  }
  delete process.env.RA3_AGENT_HOME;
  assert.equal(agentHome(), home);
  assert.equal(launch(), home);
  assert.deepEqual([...locks], [profile]);
  process.env.RA3_AGENT_HOME = isolated;
  assert.equal(launch(home), null);
  assert.equal(launch(), isolated);
  assert.equal(launch(isolated), null);
  assert.deepEqual([...locks], [profile, isolated]);
  assert.deepEqual(await readdir(isolated), []);
});

test('explicit profiles take precedence over the environment and support custom output directories', async t => {
  const dir = await fixture(t);
  const paths = appPaths(join(dir, '用户 目录'));
  assert.equal(agentHome(''), join(homedir(), '.ra3-agent'));
  assert.throws(() => agentHome('relative'));
  if (process.platform === 'win32') assert.throws(() => agentHome('\\rooted'));
  const previous = process.env.RA3_AGENT_HOME;
  process.env.RA3_AGENT_HOME = paths.root;
  t.after(() => {
    if (previous === undefined) delete process.env.RA3_AGENT_HOME;
    else process.env.RA3_AGENT_HOME = previous;
  });
  const sandbox = join(dir, 'demo');
  assert.deepEqual(await desktopHome(sandbox), appPaths(sandbox));
  await assert.rejects(stat(paths.root), { code: 'ENOENT' });
  assert.deepEqual(await desktopHome(), paths);
  const recordingsDirectory = join(dir, '我的录像');
  await writeFile(paths.settings, JSON.stringify({ recordingsDirectory }));
  const custom = await desktopHome();
  assert.equal(custom.recordings, recordingsDirectory);
  assert.deepEqual(await json(paths.settings), { recordingsDirectory });
  assert.ok((await stat(recordingsDirectory)).isDirectory());
  await writeFile(paths.settings, JSON.stringify({ botsDirectory: '../relative' }));
  assert.throws(() => appPaths(), /botsDirectory/);
});
