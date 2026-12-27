import { build } from 'esbuild';
import { readdir } from 'node:fs/promises';
import { metadataBanner, readProjectMetadata } from './bot-metadata.mjs';

const output = 'runner/dist';
const common = { bundle: true, platform: 'node', target: 'node22', format: 'cjs' };
await build({
  ...common, entryPoints: ['runner/src/cli.ts'], outfile: output + '/cli.cjs',
  banner: { js: '#!/usr/bin/env node' },
});
await build({
  ...common, entryPoints: {
    'bot-worker': 'runtime/src/bot/worker.ts',
    'advisor-eval': 'runner/src/advisor-eval.ts',
    'llm.test': 'runner/src/llm.test.ts',
    'advisor-engine.test': 'runner/src/advisor-engine.test.ts',
    'advisor-facts.test': 'runner/src/advisor-facts.test.ts',
    'advisor-eval.test': 'runner/src/advisor-eval.test.ts',
    'benchmark.test': 'runner/src/benchmark.test.ts',
    'runner.test': 'runner/src/runner.test.ts',
    'world.test': 'runner/src/world.test.ts',
    'events.test': 'runner/src/events.test.ts',
    'scheduler.test': 'runner/src/scheduler.test.ts',
    'building.test': 'runner/src/building.test.ts',
    'economy.test': 'runner/src/economy.test.ts',
    'squads.test': 'runner/src/squads.test.ts',
    'air-rush.test': 'runner/src/air-rush.test.ts',
    'armored-push.test': 'runner/src/armored-push.test.ts',
    'infantry-rush.test': 'runner/src/infantry-rush.test.ts',
  },
  entryNames: '[name]', outdir: output, outExtension: { '.js': '.cjs' },
});
for (const item of await readdir('examples', { withFileTypes: true })) {
  if (!item.isDirectory()) continue;
  const root = 'examples/' + item.name;
  const metadata = await readProjectMetadata(root);
  await build({
    ...common, entryPoints: [root + '/src/bot.ts'],
    alias: { '@ra3-agent/sdk': './sdk/src/index.ts' },
    outfile: root + '/dist/bot.cjs',
    banner: metadata && { js: metadataBanner(metadata) },
  });
}
