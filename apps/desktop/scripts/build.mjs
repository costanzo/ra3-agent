import { copyFile, mkdir } from 'node:fs/promises';
import { build } from 'esbuild';

await build({
  entryPoints: { 'main/index': 'src/main/index.ts', preload: 'src/preload.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  external: ['electron'],
  format: 'cjs',
});

await build({
  entryPoints: ['src/renderer/index.ts'],
  outdir: 'dist/renderer',
  bundle: true,
  format: 'iife',
  platform: 'browser',
});

await mkdir('dist/renderer', { recursive: true });
await Promise.all([
  copyFile('assets/icon.png', 'dist/icon.png'),
  ...['index.html', 'styles.css'].map((file) =>
    copyFile(`src/renderer/${file}`, `dist/renderer/${file}`),
  ),
]);
