import { cp, copyFile, mkdir, readdir, readFile, unlink } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { packKit } from '../../../scripts/pack-kit.mjs';
import { build } from 'esbuild';

const portraitDirectories = ['unit-portraits', 'building-portraits'];
const factionIcons = ['allies', 'soviet', 'japan'].map(faction => `faction-icons/${faction}.png`);
async function listPortraits(root, directory) {
  const entries = await readdir(`${root}/${directory}`, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter(entry => entry.isFile() && /^Portrait_\w+\.png$/.test(entry.name))
    .map(entry => `${directory}/${entry.name}`);
}
const portraitFiles = (await Promise.all(portraitDirectories.map(dir => listPortraits('assets', dir)))).flat().sort();
const portraitUrls = Object.fromEntries(portraitFiles.map(file => [basename(file, '.png'), `./${file}`]));

await build({
  entryPoints: {
    'main/index': 'src/main/index.ts',
    'main/advisor-worker': 'src/main/advisor-worker.ts',
    'main/bot-worker': '../../packages/runtime/src/bot/worker.ts',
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
    __DESKTOP_VERSION__: JSON.stringify(JSON.parse(await readFile('package.json','utf8')).version),
  },
  minify: true,
});

await Promise.all([...portraitDirectories, 'faction-icons'].map(directory => mkdir(`dist/renderer/${directory}`, { recursive: true })));
// Incremental builds must not package a second copy when a portrait changes directories.
for (const directory of portraitDirectories) {
  for (const file of await listPortraits('dist/renderer', directory)) {
    const url = portraitUrls[basename(file, '.png')];
    if (url && url !== `./${file}`) await unlink(`dist/renderer/${file}`);
  }
}
await Promise.all([
  ...['hello-bot', 'allied-baseline', 'allied-infantry-rush'].map(name =>
    copyFile(`../../examples/${name}/dist/bot.cjs`, `dist/main/${name}.cjs`)),
  copyFile('assets/icon.png', 'dist/icon.png'),
  copyFile('assets/icon.ico', 'dist/icon.ico'),
  copyFile('../../design/public/r3.svg', 'dist/renderer/r3.svg'),
  copyFile('src/renderer/index.html', 'dist/renderer/index.html'),
  copyFile('src/renderer/terrain.svg', 'dist/renderer/terrain.svg'),
  ...[...portraitFiles, ...factionIcons].map(file => copyFile(`assets/${file}`, `dist/renderer/${file}`)),
]);

// Bundle standalone npm artifacts so project creation never needs npm pack at runtime.
await packKit(resolve('dist/kit'));
await cp('../../benchmarks', 'dist/benchmarks', { recursive: true });
