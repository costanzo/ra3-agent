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
  const manifest = join(root, 'v1.0.0.json');
  const output = join(root, 'new', 'v1.0.0');
  const revision = 'b'.repeat(40);
  const sha256 = { 'RA3-Agent.zip': digest('win'), 'allied-baseline.tar.gz': digest('bot') };
  await mkdir(join(source, 'windows'), { recursive: true });
  await writeFile(join(source, 'source.txt'), revision + '\r\n');
  await writeFile(join(source, 'windows', 'RA3-Agent.zip'), 'win');
  await writeFile(join(source, 'allied-baseline.tar.gz'), 'bot');
  await writeFile(join(source, 'diagnostics.json'), 'local only');
  await writeFile(manifest, JSON.stringify({
    version: 'v1.0.0', revision, botApiVersion: 1, sdkVersion: '0.1.0', runnerVersion: '0.1.0', sha256,
  }));
  await writeFile(join(root, 'v1.0.0.md'), ['# RA3 Agent v1.0.0', revision,
    ...Object.entries(sha256).map(([name, hash]) => hash + '  ' + name)].join('\r\n'));
  return { source, output, stage: () => stageRelease(manifest, source, output),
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
