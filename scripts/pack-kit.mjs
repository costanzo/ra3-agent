import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copySkill, packages, templateFiles, templates } from './bot-kit.mjs';

export async function packKit(kit, skill = join(kit, 'skills/ra3-bot')) {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  await mkdir(kit, { recursive: true });
  await copySkill(join(cwd, 'skills/ra3-bot'), skill);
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
    for (const [source, packed] of templateFiles(template)) {
      await mkdir(dirname(join(kit, packed)), { recursive: true });
      await copyFile(join(cwd, 'examples', template, 'src', source), join(kit, packed));
    }
  }
  await writeFile(join(kit, 'artifacts.json'), JSON.stringify(artifacts));
}
