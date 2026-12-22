import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { embedBotMetadata, metadataBanner, metadataLabel, readProjectMetadata, readScriptMetadata } from './bot-metadata.mjs';
import { templates } from './bot-kit.mjs';

const bot = {
  id: 'test.example', name: '测试机器人', version: '1.2.0-rc.1+test', description: '守卫基地',
  author: '小张', faction: 'allies', tags: ['步兵', '防守'], apiVersion: 1, homepage: 'https://example.org/',
};

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'ra3-metadata-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, file: join(root, '改名.cjs'), manifest: join(root, 'bot.json') };
}

test('project metadata survives bundling, renaming and repeated injection without evaluating the script', async t => {
  const { root, file, manifest } = await workspace(t);
  const meta = { ...bot, description: '*/ throw Error("not code"); /*' };
  const source = '#!/usr/bin/env node\r\nthrow new Error("do not execute");';
  await writeFile(file, source);
  await writeFile(manifest, '\ufeff' + JSON.stringify({ $schema: './bot.schema.json', ...meta }));
  assert.deepEqual(await readProjectMetadata(root), meta);
  await embedBotMetadata(root, file);
  assert.deepEqual(await readScriptMetadata(file), meta);
  const compiled = await readFile(file, 'utf8');
  assert.equal(compiled.split('*/').length, 2);
  assert.ok(compiled.startsWith('#!/usr/bin/env node\r\n/* ==RA3Bot=='));
  await embedBotMetadata(root, file);
  assert.equal(await readFile(file, 'utf8'), compiled);
  await writeFile(manifest, JSON.stringify(bot));
  await embedBotMetadata(root, file);
  assert.deepEqual(await readScriptMetadata(file), bot);
  assert.equal((await readFile(file, 'utf8')).split('/* ==RA3Bot==').length, 2);
  assert.equal(metadataLabel(bot), '测试机器人 v1.2.0-rc.1+test');
});

test('old, invalid, truncated and misplaced headers fall back without executing user code', async t => {
  const { root, file } = await workspace(t);
  assert.equal(await readProjectMetadata(root), undefined);
  const banner = metadataBanner(bot);
  for (const source of [
    'throw new Error("legacy")', '/* ==RA3Bot== { ==/RA3Bot== */', banner.slice(0, -3),
    'const value = ' + JSON.stringify(banner), ' '.repeat(16 * 1024) + banner,
    banner.replace('"apiVersion": 1', '"apiVersion": -1'),
  ]) {
    await writeFile(file, source);
    assert.equal(await readScriptMetadata(file), undefined);
  }
  await writeFile(file, '\ufeff' + banner.replaceAll('\n', '\r\n') + '\n' + 'x'.repeat(1024 * 1024));
  assert.deepEqual(await readScriptMetadata(file), bot);
});

test('an invalid bot.json fails the build with a field diagnostic before touching the entry', async t => {
  const { root, file, manifest } = await workspace(t);
  await writeFile(file, 'original');
  for (const [field, value] of Object.entries({
    id: '../bad', name: '  ', version: 'abc', description: '字'.repeat(501), author: 12,
    faction: 'other', tags: ['a', 'a'], apiVersion: '1', homepage: 'javascript:alert(1)',
  })) {
    await writeFile(manifest, JSON.stringify({ ...bot, [field]: value }));
    await assert.rejects(embedBotMetadata(root, file), new RegExp(field));
  }
  await writeFile(manifest, '{');
  await assert.rejects(readProjectMetadata(root), /JSON/);
  await writeFile(manifest, ' '.repeat(16 * 1024) + '{}');
  await assert.rejects(readProjectMetadata(root), /16 KiB/);
  assert.equal(await readFile(file, 'utf8'), 'original');
});

test('every official example carries its unique project metadata and includes its SDK', async () => {
  const ids = new Set();
  for (const name of templates) {
    const root = join('examples', name);
    const file = join(root, 'dist/bot.cjs');
    const meta = await readProjectMetadata(root);
    assert.ok(meta, name);
    assert.deepEqual(await readScriptMetadata(file), meta);
    assert.doesNotMatch(await readFile(file, 'utf8'), /require\(["']@ra3-agent\/sdk["']\)/);
    ids.add(meta.id);
  }
  assert.equal(ids.size, templates.length);
});
