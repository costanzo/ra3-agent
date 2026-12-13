import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packages, templates } from './bot-kit.mjs';

export async function packKit(kit) {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  await mkdir(kit, { recursive: true });
  const artifacts = {};
  for (const name of packages) {
    const packed = execFileSync(process.execPath, [
      process.env.npm_execpath, 'pack', '--workspace', name, '--json', '--pack-destination', kit,
    ], { cwd, encoding: 'utf8' });
    const [{ filename, version, shasum }] = JSON.parse(packed);
    artifacts[name] = { filename, version, shasum };
  }
  // Use the compiler already installed by the root lockfile. New projects can install offline.
  const [{ filename }] = JSON.parse(execFileSync(process.execPath, [
    process.env.npm_execpath, 'pack', './node_modules/typescript', '--json', '--pack-destination', kit,
  ], { cwd, encoding: 'utf8' }));
  artifacts.typescript = { filename };
  for (const template of templates) {
    await copyFile(join(cwd, 'examples', template, 'src/bot.ts'), join(kit, template + '.ts'));
  }
  await writeFile(join(kit, 'artifacts.json'), JSON.stringify(artifacts));
}
