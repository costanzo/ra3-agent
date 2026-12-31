import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { discoverExamples } from './examples.mjs';
import { metadataBanner } from './bot-metadata.mjs';
// Validate the packaged JSON with the same loader used by consumers before bundling any hosts.
import { catalogVersion, gameCatalog } from '../sdk/dist/catalog.js';

const archive = '../contracts/generated/catalogs';
await mkdir(archive, { recursive: true });
await writeFile(
  `${archive}/${catalogVersion.contentHash}.catalog.json`,
  JSON.stringify({ version: catalogVersion, data: gameCatalog }),
);

const output = 'runner/dist';
const common = { bundle: true, platform: 'node', target: 'node22', format: 'cjs', loader: { '.catalog.json': 'text' } };
await build({
  ...common,
  entryPoints: ['runner/src/cli.ts'],
  outfile: output + '/cli.cjs',
  banner: { js: '#!/usr/bin/env node' },
});
await build({
  ...common,
  entryPoints: {
    'bot-worker': 'runner/src/worker.ts',
    'advisor-eval': 'runner/src/advisor-eval.ts',
    ...Object.fromEntries(
      (await readdir('runner/src'))
        .filter(name => name.endsWith('.test.ts'))
        .map(name => [name.slice(0, -3), 'runner/src/' + name]),
    ),
  },
  entryNames: '[name]',
  outdir: output,
  outExtension: { '.js': '.cjs' },
});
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
