import { build } from 'esbuild';
import { readdir } from 'node:fs/promises';

const output = 'apps/bot-runner/dist';
const common = { bundle: true, platform: 'node', target: 'node22', format: 'cjs' };
await build({
  ...common, entryPoints: ['apps/bot-runner/src/cli.ts'], outfile: output + '/cli.cjs',
  banner: { js: '#!/usr/bin/env node' },
});
await build({
  ...common, entryPoints: {
    'bot-worker': 'packages/runtime/src/bot/worker.ts',
    'benchmark.test': 'apps/bot-runner/src/benchmark.test.ts',
    'runner.test': 'apps/bot-runner/src/runner.test.ts',
    'world.test': 'apps/bot-runner/src/world.test.ts',
    'events.test': 'apps/bot-runner/src/events.test.ts',
    'scheduler.test': 'apps/bot-runner/src/scheduler.test.ts',
    'building.test': 'apps/bot-runner/src/building.test.ts',
    'economy.test': 'apps/bot-runner/src/economy.test.ts',
    'squads.test': 'apps/bot-runner/src/squads.test.ts',
    'infantry-rush.test': 'apps/bot-runner/src/infantry-rush.test.ts',
  },
  entryNames: '[name]', outdir: output, outExtension: { '.js': '.cjs' },
});
for (const item of await readdir('examples', { withFileTypes: true })) {
  if (!item.isDirectory()) continue;
  const name = item.name;
  await build({
    ...common, entryPoints: ['examples/' + name + '/src/bot.ts'],
    outfile: 'examples/' + name + '/dist/bot.cjs', packages: 'external',
  });
}
