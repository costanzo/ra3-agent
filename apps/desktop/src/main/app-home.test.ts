import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { agentHome, appPaths } from '../../../../scripts/app-paths.mjs';
import { desktopHome, initializeHome } from './app-home';
import { AdvisorProfiles } from './advisor-profiles';
import { AdvisorHost } from './advisor-host';
import { LocalBotLibrary } from './bot-library';
import { ScriptLibrary } from './strategy-scripts/library';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-home-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dev = join(dir, 'ra3-agent-desktop');
  const release = join(dir, 'RA3 Agent');
  await mkdir(dev);
  await mkdir(release);
  const paths = appPaths(join(dir, '用户 目录'));
  return { dir, paths, dev, release };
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

test('migration merges both libraries, keeps the latest selection and never reimports a removed bot', async t => {
  const { paths, dev, release } = await fixture(t);
  const bot = { id: 'rush', name: 'Rush', kind: 'script', path: join(dev, 'bot.cjs'), autoReload: true };
  const other = { ...bot, id: 'other', path: join(dev, 'other.cjs') };
  const old = join(dev, 'robots.json');
  await writeFile(
    old,
    JSON.stringify({ items: [{ ...bot, id: 'duplicate', autoReload: false }, other], selectedId: 'hello-bot' }),
  );
  await utimes(old, 1, 1);
  const current = JSON.stringify({ items: [bot], selectedId: bot.id });
  await writeFile(join(release, 'robots.json'), current);
  const version = { id: 'a', name: 'a', apiVersion: 1, source: 'example', tests: '', savedAt: 1, revision: 1 };
  await writeFile(
    join(dev, 'strategy-scripts.json'),
    JSON.stringify({ format: 1, presetId: 'a', versions: [version] }),
  );
  await utimes(join(dev, 'strategy-scripts.json'), 1, 1);
  const next = { ...version, id: 'b', savedAt: 2, revision: 2 };
  await writeFile(
    join(release, 'strategy-scripts.json'),
    JSON.stringify({ format: 1, presetId: null, versions: [next, version] }),
  );
  assert.deepEqual((await initializeHome(paths, [dev, release])).warnings, []);
  assert.deepEqual(await json(paths.settings), {});
  assert.deepEqual(await json(paths.robots), { items: [bot, other], selectedId: 'rush' });
  assert.deepEqual(ScriptLibrary.parse(await readFile(paths.strategyScripts, 'utf8')), {
    presetId: null,
    versions: [next, version],
  });
  assert.equal(await readFile(join(release, 'robots.json'), 'utf8'), current);
  const first = library(paths.robots);
  await first.load();
  assert.equal(first.state.selectedId, 'rush');
  assert.equal(first.state.activeId, null);
  assert.ok((await first.run({ type: 'remove', id: bot.id })).ok);
  first.close();
  await unlink(paths.strategyScripts);
  await initializeHome(paths, [release, dev]);
  assert.deepEqual((await json(paths.robots)).items, [other]);
  await assert.rejects(stat(paths.strategyScripts), { code: 'ENOENT' });
});

test('only validated profiles and opaque credentials migrate, with no automatic model activation', async t => {
  const { paths, dev, release } = await fixture(t);
  const config = {
    protocol: 'responses' as const,
    endpoint: 'https://example.org/v1/responses',
    model: 'test',
    output: 'json' as const,
  };
  const secrets = {
    isEncryptionAvailable: () => true,
    encryptString: () => Buffer.from('opaque'),
    decryptString: () => 'responses\n' + config.endpoint + '\nprivate-key',
  };
  const profiles = new AdvisorProfiles(join(dev, 'advisor.json'), secrets);
  const id = await profiles.save(undefined, config, 'private-key');
  await writeFile(join(release, 'advisor.json'), '{broken');
  const { warnings, importedAdvisor } = await initializeHome(paths, [release, dev]);
  assert.equal(warnings.length, 1);
  assert.equal(importedAdvisor, true);
  assert.equal((await initializeHome(paths, [release, dev])).importedAdvisor, false);
  assert.doesNotMatch(await readFile(paths.advisor, 'utf8'), /private-key/);
  const saved = new AdvisorProfiles(paths.advisor, secrets);
  await saved.load();
  assert.equal(saved.resolve(id).key, 'private-key');
  const host = new AdvisorHost(
    new AdvisorProfiles(paths.advisor, {
      ...secrets,
      decryptString: () => {
        throw Error();
      },
    }),
    () => {},
  );
  await host.load(importedAdvisor);
  assert.equal(host.state.active, 'off');
  assert.match(host.state.error!, /重新填写/);
  assert.equal(host.state.profiles[0].id, id);
  assert.doesNotMatch(JSON.stringify(host.state), /private-key|opaque/);
  host.close();
});

test('existing preferences survive migration and conflicting saves leave both disk and selection intact', async t => {
  const { paths, dev } = await fixture(t);
  await mkdir(paths.config, { recursive: true });
  await writeFile(paths.robots, JSON.stringify({ selectedId: 'hello-bot', items: [] }));
  await writeFile(join(dev, 'robots.json'), JSON.stringify({ selectedId: 'allied-baseline', items: [] }));
  await initializeHome(paths, [dev]);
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

test('explicit profiles isolate legacy data and support custom output directories', async t => {
  const { dir, paths, dev } = await fixture(t);
  assert.equal(agentHome(''), join(homedir(), '.ra3-agent'));
  assert.throws(() => agentHome('relative'));
  if (process.platform === 'win32') assert.throws(() => agentHome('\\rooted'));
  await writeFile(join(dev, 'robots.json'), JSON.stringify({ selectedId: 'hello-bot', items: [] }));
  const previous = process.env.RA3_AGENT_HOME;
  process.env.RA3_AGENT_HOME = paths.root;
  t.after(() => {
    if (previous === undefined) delete process.env.RA3_AGENT_HOME;
    else process.env.RA3_AGENT_HOME = previous;
  });
  const sandbox = join(dir, 'demo');
  await mkdir(sandbox);
  await writeFile(join(sandbox, 'robots.json'), JSON.stringify({ selectedId: 'allied-infantry-rush', items: [] }));
  const isolated = await desktopHome(dir, sandbox);
  assert.equal((await json(isolated.paths.robots)).selectedId, 'allied-infantry-rush');
  await assert.rejects(stat(paths.root), { code: 'ENOENT' });
  assert.deepEqual((await desktopHome(dir)).paths, paths);
  await assert.rejects(stat(paths.robots), { code: 'ENOENT' });
  const recordingsDirectory = join(dir, '我的录像');
  await writeFile(paths.settings, JSON.stringify({ recordingsDirectory }));
  const custom = await desktopHome(dir);
  assert.equal(custom.paths.recordings, recordingsDirectory);
  assert.ok((await stat(recordingsDirectory)).isDirectory());
  await writeFile(paths.settings, JSON.stringify({ botsDirectory: '../relative' }));
  assert.throws(() => appPaths(), /botsDirectory/);
});
