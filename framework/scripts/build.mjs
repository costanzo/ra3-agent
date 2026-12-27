import { readdir } from 'node:fs/promises';
import { build } from 'esbuild';
import { discoverExamples } from './examples.mjs';
import { metadataBanner } from './bot-metadata.mjs';

const output = 'runner/dist';
const common = { bundle: true, platform: 'node', target: 'node22', format: 'cjs' };
await build({
  ...common,
  entryPoints: ['runner/src/cli.ts'],
  outfile: output + '/cli.cjs',
  banner: { js: '#!/usr/bin/env node' },
});
await build({
  ...common,
  entryPoints: {
    'bot-worker': 'runtime/src/bot/worker.ts',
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
