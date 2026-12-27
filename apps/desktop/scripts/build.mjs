import { cp, copyFile, mkdir, readdir, readFile, unlink } from 'node:fs/promises';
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

// SDK recordings contain template IDs. Use the same localized names as the live launcher.
async function replayNames() {
  const catalog = name => readFile(`../launcher/game/src/catalogs/${name}.rs`, 'utf8');
  const units = await catalog('units');
  const buildings = await catalog('buildings');
  const names = new Map();
  for (const [, id, name] of units.matchAll(/\((0x[\dA-F]{8}),\s*"([^"]+)"/g)) names.set(id, name);
  for (const [, id, name] of buildings.matchAll(/(0x[\dA-F]{8}|ALLIED_REFINERY)\s*=>\s*"([^"]+)"/g))
    names.set(id === 'ALLIED_REFINERY' ? '0x8ECE261C' : id, name);
  for (const [, variants, id] of buildings.matchAll(/^\s*((?:0x[\dA-F]{8}\s*\|\s*)*0x[\dA-F]{8})\s*=>\s*(0x[\dA-F]{8}|ALLIED_REFINERY),/gm)) {
    const name = names.get(id === 'ALLIED_REFINERY' ? '0x8ECE261C' : id);
    if (name) for (const variant of variants.split(/\s*\|\s*/)) names.set(variant, name);
  }
  if (!names.has('0x139CBC97') || !names.has('0x61A093F6')) throw new Error('无法读取回放对象名称。');
  return Object.fromEntries(names);
}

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
  platform: 'node',
  external: ['electron'],
  alias: { '@ra3-agent/sdk': '../../framework/sdk/src/index.ts' },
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
    __REPLAY_NAMES__: JSON.stringify(await replayNames()),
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
  ...['hello-bot', 'allied-baseline', 'allied-infantry-rush', 'allied-air-rush', 'allied-armored-push'].map(name =>
    copyFile(`../../framework/examples/${name}/dist/bot.cjs`, `dist/main/${name}.cjs`)),
  copyFile('assets/icon.png', 'dist/icon.png'),
  copyFile('assets/icon.ico', 'dist/icon.ico'),
  copyFile('../../design/public/r3.svg', 'dist/renderer/r3.svg'),
  copyFile('src/renderer/index.html', 'dist/renderer/index.html'),
  ...[...portraitFiles, ...factionIcons].map(file => copyFile(`assets/${file}`, `dist/renderer/${file}`)),
]);

// Bundle standalone npm artifacts so project creation never needs npm pack at runtime.
await packKit(resolve('dist/kit'));
await cp('../../benchmarks', 'dist/benchmarks', { recursive: true });
