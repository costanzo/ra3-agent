import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { packKit } from './pack-kit.mjs';

// Keep the installable folder name stable, even when staging several builds.
const skill = resolve(process.argv[2] || '../artifacts/skills', 'ra3-bot');
await mkdir(dirname(skill), { recursive: true });
await mkdir(skill);
const kit = join(skill, 'assets/kit');
await packKit(kit, skill);
await copyFile('scripts/bot-kit.mjs', join(kit, 'bot-kit.mjs'));
await copyFile('../LICENSE', join(skill, 'LICENSE'));
for (const name of ['smoke.json', 'infantry-rush.json']) {
  await copyFile(join('../benchmarks', name), join(kit, name));
}
console.log('离线 Skill', skill);
