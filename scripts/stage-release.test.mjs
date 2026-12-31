import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkRelease, stageRelease } from './stage-release.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t, version = 'v0.1.2') {
  const root = await mkdtemp(join(tmpdir(), 'ra3-stage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'frozen');
  const manifest = join(root, version + '.json');
  const output = join(root, 'new', version);
  const revision = 'b'.repeat(40);
  const sha256 = { 'RA3-Agent.zip': digest('win') };
  await mkdir(join(source, 'windows'), { recursive: true });
  await writeFile(join(source, 'source.txt'), revision + '\r\n');
  await writeFile(join(source, 'windows', 'RA3-Agent.zip'), 'win');
  await writeFile(join(source, 'diagnostics.json'), 'local only');
  await writeFile(manifest, JSON.stringify({
    version, prerelease: true, revision, botApiVersion: 1, sdkVersion: '0.1.0', runnerVersion: '0.1.0', sha256,
  }));
  await writeFile(join(root, version + '.md'), ['# RA3 Agent ' + version + ' 内测版', revision,
    sha256['RA3-Agent.zip'] + '  RA3-Agent.zip'].join('\r\n'));
  return { source, manifest, output, stage: () => stageRelease(manifest, source, output),
    check: () => checkRelease(manifest, output) };
}

test('stages only public assets with portable checksums and never overwrites a release', async t => {
  const { stage, output, check } = await fixture(t);
  await stage();
  await check();
  assert.deepEqual((await readdir(output)).sort(), ['RA3-Agent.zip', 'SHA256SUMS']);
  assert.equal(await readFile(join(output, 'SHA256SUMS'), 'utf8'), digest('win') + '  RA3-Agent.zip\n');
  await assert.rejects(stage, { code: 'EEXIST' });
});

test('rejects historical multi-archive manifests before staging or checking files', async t => {
  const { manifest, stage, check, output } = await fixture(t, 'v0.1.1');
  const info = JSON.parse(await readFile(manifest, 'utf8'));
  info.sha256['allied-baseline.tar.gz'] = digest('bot');
  await writeFile(manifest, JSON.stringify(info));
  await assert.rejects(stage, /附件不匹配/);
  await assert.rejects(check, /附件不匹配/);
  await assert.rejects(readdir(output), { code: 'ENOENT' });
});

test('keeps optional offline outputs out of future releases', async t => {
  const { source, manifest, stage, output, check } = await fixture(t, 'v1.0.0');
  const info = JSON.parse(await readFile(manifest, 'utf8'));
  info.botApiVersion = 2;
  delete info.runnerVersion;
  await writeFile(manifest, JSON.stringify(info));
  await writeFile(join(source, 'allied-baseline.tar.gz'), 'local only');
  await stage();
  await check();
  assert.deepEqual((await readdir(output)).sort(), ['RA3-Agent.zip', 'SHA256SUMS']);
});

test('checks the separate Runner version on historical releases', async t => {
  const { manifest, stage } = await fixture(t);
  const info = JSON.parse(await readFile(manifest, 'utf8'));
  delete info.runnerVersion;
  await writeFile(manifest, JSON.stringify(info));
  await assert.rejects(stage, /Runner/);
  await writeFile(manifest, JSON.stringify({ ...info, botApiVersion: 2, runnerVersion: 'invalid' }));
  await assert.rejects(stage, /Runner/);
});

test('rejects an obsolete attachment in the manifest or release notes', async t => {
  const { manifest, stage } = await fixture(t);
  const original = await readFile(manifest, 'utf8');
  const info = JSON.parse(original);
  info.sha256['allied-baseline.tar.gz'] = digest('bot');
  await writeFile(manifest, JSON.stringify(info));
  await assert.rejects(stage, /附件不匹配/);
  await writeFile(manifest, original);
  const notes = manifest.replace(/\.json$/, '.md');
  const body = await readFile(notes, 'utf8');
  for (const link of ['./allied-baseline.tar.gz', 'release.json', 'https://github.com/costanzo/ra3-agent/releases/download/v0.1.2/RELEASE.md']) {
    await writeFile(notes, body + '\n[旧附件](' + link + ')');
    await assert.rejects(stage, /已移除的附件/);
  }
  await writeFile(notes, body + '\n[发布流程](./docs/v1/release.md)');
  await stage();
});

test('rejects a release whose prerelease status contradicts the notes', async t => {
  const { manifest, stage, output } = await fixture(t);
  const info = JSON.parse(await readFile(manifest, 'utf8'));
  await writeFile(manifest, JSON.stringify({ ...info, prerelease: false }));
  await assert.rejects(stage, /内测标识/);
  await assert.rejects(readdir(output), { code: 'ENOENT' });
});

test('still accepts a stable manifest without a prerelease flag', async t => {
  const { manifest, stage, check } = await fixture(t);
  const info = JSON.parse(await readFile(manifest, 'utf8'));
  delete info.prerelease;
  await writeFile(manifest, JSON.stringify(info));
  const notes = manifest.replace(/\.json$/, '.md');
  await writeFile(notes, (await readFile(notes, 'utf8')).replace(' 内测版', ''));
  await stage();
  await check();
});

for (const name of ['source.txt', 'windows/RA3-Agent.zip']) {
  test('rejects changed input before staging ' + name, async t => {
    const { stage, source, output } = await fixture(t);
    await writeFile(join(source, name), 'other build');
    await assert.rejects(stage, /冻结/);
    await assert.rejects(readdir(output), { code: 'ENOENT' });
  });
}

for (const name of ['RA3-Agent.zip', 'allied-baseline.tar.gz', 'release.json', 'RELEASE.md', 'SHA256SUMS', 'local.jsonl']) {
  test('detects modified or extra file ' + name, async t => {
    const { stage, output, check } = await fixture(t);
    await stage();
    await writeFile(join(output, name), 'unexpected');
    await assert.rejects(check, /发布/);
  });
}
