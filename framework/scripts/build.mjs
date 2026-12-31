import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { discoverExamples } from './examples.mjs';
import { metadataBanner } from './bot-metadata.mjs';
// Validate the packaged JSON with the same loader used by consumers before bundling any hosts.
import { catalogVersion, gameCatalog } from '../sdk/dist/catalog.js';

const archive = new URL('../../game-data/generated/', import.meta.url);
await mkdir(archive, { recursive: true });
await writeFile(
  new URL(`${catalogVersion.contentHash}.catalog.json`, archive),
  JSON.stringify({ version: catalogVersion, data: gameCatalog }),
);

const common = { bundle: true, platform: 'node', target: 'node22', format: 'cjs', loader: { '.catalog.json': 'text' } };
await build({
  ...common,
  entryPoints: ['sdk/cli/index.ts'],
  outfile: 'sdk/dist/cli.cjs',
  banner: { js: '#!/usr/bin/env node' },
});
await build({
  ...common,
  entryPoints: ['sdk/cli/worker.ts'],
  outfile: 'sdk/dist/bot-worker.cjs',
});
if (process.argv.includes('--tests')) {
  const tests = (await readdir('tests/src')).filter(name => name.endsWith('.test.ts'));
  await build({
    ...common,
    entryPoints: tests.map(name => 'tests/src/' + name),
    outdir: 'tests/dist',
    outExtension: { '.js': '.cjs' },
  });
  // Bundled BotProcess resolves the worker relative to its own file.
  await copyFile('sdk/dist/bot-worker.cjs', 'tests/dist/bot-worker.cjs');
}
if (process.argv.includes('--eval')) {
  await build({
    ...common,
    entryPoints: ['advisor/eval/advisor-eval.ts'],
    outfile: 'advisor/dist/advisor-eval.cjs',
  });
}
for (const { id, metadata } of await discoverExamples('examples')) {
  const root = 'examples/' + id;
  await build({
    ...common,
    entryPoints: [root + '/src/bot.ts'],
    alias: { '@ra3-agent/sdk': './sdk/src/index.ts' },
    outfile: root + '/dist/bot.cjs',
    banner: metadata && { js: metadataBanner(metadata) },
  });
}
