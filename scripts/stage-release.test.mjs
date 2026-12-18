import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkRelease, stageRelease } from './stage-release.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'ra3-stage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'frozen');
  const manifest = join(root, 'v0.1.0.json');
  const output = join(root, 'new', 'v0.1.0');
  const revision = 'b'.repeat(40);
  const sha256 = { 'RA3-Agent.zip': digest('win'), 'allied-baseline.tar.gz': digest('bot') };
  await mkdir(join(source, 'windows'), { recursive: true });
  await writeFile(join(source, 'source.txt'), revision + '\r\n');
  await writeFile(join(source, 'windows', 'RA3-Agent.zip'), 'win');
  await writeFile(join(source, 'allied-baseline.tar.gz'), 'bot');
  await writeFile(join(source, 'diagnostics.json'), 'local only');
  await writeFile(manifest, JSON.stringify({
    version: 'v0.1.0', prerelease: true, revision, botApiVersion: 1, sdkVersion: '0.1.0', runnerVersion: '0.1.0', sha256,
  }));
  await writeFile(join(root, 'v0.1.0.md'), ['# RA3 Agent v0.1.0 内测版', revision,
    ...Object.entries(sha256).map(([name, hash]) => hash + '  ' + name)].join('\r\n'));
  return { source, manifest, output, stage: () => stageRelease(manifest, source, output),
    check: () => checkRelease(manifest, output) };
}

test('stages only public assets with portable checksums and never overwrites a release', async t => {
  const { stage, output, check } = await fixture(t);
  await stage();
  await check();
  const names = ['RA3-Agent.zip', 'allied-baseline.tar.gz', 'release.json', 'RELEASE.md'];
  assert.deepEqual((await readdir(output)).sort(), [...names, 'SHA256SUMS'].sort());
  const rows = await Promise.all(names.map(async name => digest(await readFile(join(output, name))) + '  ' + name));
  assert.equal(await readFile(join(output, 'SHA256SUMS'), 'utf8'), rows.join('\n') + '\n');
  await assert.rejects(stage, { code: 'EEXIST' });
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

for (const name of ['source.txt', 'windows/RA3-Agent.zip', 'allied-baseline.tar.gz']) {
  test('rejects changed input before staging ' + name, async t => {
    const { stage, source, output } = await fixture(t);
    await writeFile(join(source, name), 'other build');
    await assert.rejects(stage, /冻结/);
    await assert.rejects(readdir(output), { code: 'ENOENT' });
  });
}

for (const name of ['RA3-Agent.zip', 'release.json', 'RELEASE.md', 'SHA256SUMS', 'local.jsonl']) {
  test('detects modified or extra file ' + name, async t => {
    const { stage, output, check } = await fixture(t);
    await stage();
    await writeFile(join(output, name), 'unexpected');
    await assert.rejects(check, /发布/);
  });
}
