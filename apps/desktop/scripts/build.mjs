import { cp, copyFile, mkdir, readdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { packKit } from '../../../scripts/pack-kit.mjs';
import { build } from 'esbuild';

const portraitDirectories = ['unit-portraits', 'building-portraits'];
const factionIcons = ['allies', 'soviet', 'japan'].map(faction => `faction-icons/${faction}.png`);
const portraitFiles = (await Promise.all(portraitDirectories.map(async directory => {
  const entries = await readdir(`assets/${directory}`, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter(entry => entry.isFile() && /^Portrait_\w+\.png$/.test(entry.name))
    .map(entry => `${directory}/${entry.name}`);
}))).flat().sort();
const portraitUrls = Object.fromEntries(portraitFiles.map(file => [basename(file, '.png'), `./${file}`]));

await build({
  entryPoints: {
    'main/index': 'src/main/index.ts',
    'main/advisor-worker': 'src/main/advisor-worker.ts',
    'main/bot-worker': '../../packages/runtime/src/bot/worker.ts',
    'main/hello-bot': '../../examples/hello-bot/src/bot.ts',
    'main/allied-baseline': '../../examples/allied-baseline/src/bot.ts',
    'main/allied-infantry-rush': '../../examples/allied-infantry-rush/src/bot.ts',
    'main/strategy-worker': 'src/main/strategy-scripts/worker.ts',
    preload: 'src/preload.ts',
  },
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  external: ['electron'],
  alias: { '@ra3-agent/sdk': '../../packages/sdk/src/index.ts' },
  format: 'cjs',
});

await build({
  entryPoints: ['src/renderer/index.tsx'],
  outdir: 'dist/renderer',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  define: {
    'process.env.NODE_ENV': '"production"',
    __PORTRAIT_URLS__: JSON.stringify(portraitUrls),
  },
  minify: true,
});

await Promise.all([...portraitDirectories, 'faction-icons'].map(directory => mkdir(`dist/renderer/${directory}`, { recursive: true })));
await Promise.all([
  copyFile('assets/icon.png', 'dist/icon.png'),
  copyFile('src/renderer/index.html', 'dist/renderer/index.html'),
  ...[...portraitFiles, ...factionIcons].map(file => copyFile(`assets/${file}`, `dist/renderer/${file}`)),
]);

// Bundle standalone npm artifacts so project creation never needs npm pack at runtime.
await packKit(resolve('dist/kit'));
await cp('../../benchmarks', 'dist/benchmarks', { recursive: true });
