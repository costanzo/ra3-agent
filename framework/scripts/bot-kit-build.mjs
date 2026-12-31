// Runs in a generated project after TypeScript has checked the sources.
import { embedBotMetadata, metadataBanner, readProjectMetadata } from './bot-metadata.mjs';

if (process.argv[2] === '--bundle') {
  const { build } = await import('esbuild-wasm');
  await build({
    entryPoints: ['src/bot.ts'],
    outfile: 'dist/bot.cjs',
    bundle: true,
    loader: { '.catalog.json': 'text' },
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    banner: { js: metadataBanner(await readProjectMetadata('.')) },
  });
} else {
  await embedBotMetadata('.', 'dist/bot.js');
}
