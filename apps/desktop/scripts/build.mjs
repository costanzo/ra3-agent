import { cp, copyFile, mkdir, readdir, readFile, realpath, rm, unlink } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { packKit } from '../../../framework/scripts/pack-kit.mjs';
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
    'main/bot-worker': '../../framework/runtime/src/bot/worker.ts',
    preload: 'src/preload.ts',
  },
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  loader: { '.catalog.json': 'text' },
  platform: 'node',
  external: ['electron'],
  alias: { '@ra3-agent/sdk': '../../framework/sdk/src/index.ts' },
  format: 'cjs',
});

await build({
  entryPoints: ['src/renderer/index.tsx'],
  outdir: 'dist/renderer',
  bundle: true,
  loader: { '.catalog.json': 'text' },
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
// A removed or relocated template must not survive in a later Windows release.
const desktop = await realpath(resolve(import.meta.dirname, '..'));
const kit = resolve(desktop, 'dist/kit');
if ((await realpath('dist')) !== resolve(desktop, 'dist')) throw new Error('Unexpected desktop build directory');
const previous = await realpath(kit).catch(error => {
  if (error.code !== 'ENOENT') throw error;
});
if (previous && previous !== kit) throw new Error('Unexpected generated kit directory');
if (previous) await rm(kit, { recursive: true });
const { builtins } = await packKit(kit);
await Promise.all([
  ...builtins.map(name =>
    copyFile(`../../framework/examples/${name}/dist/bot.cjs`, `dist/main/${name}.cjs`)),
  copyFile('assets/icon.png', 'dist/icon.png'),
  copyFile('assets/icon.ico', 'dist/icon.ico'),
  copyFile('../../design/public/r3.svg', 'dist/renderer/r3.svg'),
  copyFile('src/renderer/index.html', 'dist/renderer/index.html'),
  ...[...portraitFiles, ...factionIcons].map(file => copyFile(`assets/${file}`, `dist/renderer/${file}`)),
]);

await cp('../../benchmarks', 'dist/benchmarks', { recursive: true });
