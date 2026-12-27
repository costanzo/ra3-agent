import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPackages, buildScripts, copySkill, packages } from './bot-kit.mjs';
import { packExamples } from './examples.mjs';

export async function packKit(kit, skill = join(kit, 'skills/ra3-bot')) {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  await mkdir(kit, { recursive: true });
  await copySkill(join(cwd, '../skills/ra3-bot'), skill);
  const artifacts = {};
  for (const name of packages) {
    const packed = execFileSync(process.execPath, [
      process.env.npm_execpath, 'pack', '--workspace', name, '--json', '--pack-destination', kit,
    ], { cwd, encoding: 'utf8' });
    const [{ filename, version, shasum }] = JSON.parse(packed);
    artifacts[name] = { filename, version, shasum };
  }
  // The compiler and portable bundler work offline, including on a different OS.
  for (const name of buildPackages) {
    const [{ filename }] = JSON.parse(execFileSync(process.execPath, [
      process.env.npm_execpath, 'pack', './node_modules/' + name, '--json', '--pack-destination', kit,
    ], { cwd, encoding: 'utf8' }));
    artifacts[name] = { filename };
  }
  await copyFile(join(cwd, '../contracts/bot.schema.json'), join(kit, 'bot.schema.json'));
  for (const file of buildScripts) {
    await copyFile(join(cwd, 'scripts', file), join(kit, file));
  }
  Object.assign(artifacts, await packExamples(join(cwd, 'examples'), kit));
  await writeFile(join(kit, 'artifacts.json'), JSON.stringify(artifacts));
  return artifacts;
}
