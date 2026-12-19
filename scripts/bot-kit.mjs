import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const templates = ['hello-bot', 'sentry-bot', 'production-bot', 'custom-manager', 'allied-baseline', 'allied-infantry-rush'];
export const packages = ['@ra3-agent/sdk', '@ra3-agent/runner'];

// Keep the original single-file kit paths stable, including those linked by the offline guide.
export function templateFiles(example) {
  if (example !== 'allied-infantry-rush') return [['bot.ts', example + '.ts']];
  return ['bot', 'config', 'construction', 'production', 'intelligence', 'scout', 'squads', 'combat', 'weapons',
    'movement', 'towers', 'evasion', 'response', 'cleanup', 'targeting']
    .map(name => [name + '.ts', join(example, name + '.ts')]);
}

export async function installKit(kit, vendor) {
  const artifacts = JSON.parse(await readFile(join(kit, 'artifacts.json'), 'utf8'));
  await mkdir(vendor, { recursive: true });
  const dependencies = {};
  for (const name of packages) {
    const { filename } = artifacts[name];
    await copyFile(join(kit, filename), join(vendor, filename), constants.COPYFILE_EXCL);
    dependencies[name] = 'file:vendor/' + filename;
  }
  return dependencies;
}

// Only copy the authoring resources. A standalone skill can itself contain the entire kit.
export async function copySkill(source, destination) {
  const files = [
    'SKILL.md', 'agents/openai.yaml', 'scripts/create.mjs', 'scripts/probe.mjs', 'scripts/replay.mjs',
    'references/production.md', 'references/reinforcement.md', 'references/tactics.md', 'references/testing.md',
  ];
  for (const name of files) {
    const file = join(destination, name);
    await mkdir(dirname(file), { recursive: true });
    await copyFile(join(source, name), file);
  }
}

export async function createBot(kit, target, example, skill = join(kit, 'skills/ra3-bot')) {
  if (!templates.includes(example)) throw new Error('未知的 Bot 模板');
  // Reserve the name exclusively. Never merge with or clean up a pre-existing directory.
  try { await mkdir(target); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('目标目录已存在，请换一个新目录名。');
    throw error;
  }
  const dependencies = await installKit(kit, join(target, 'vendor'));
  await copySkill(skill, join(target, '.agents/skills/ra3-bot'));
  await mkdir(join(target, 'src'));
  for (const [source, packed] of templateFiles(example)) {
    await copyFile(join(kit, packed), join(target, 'src', source), constants.COPYFILE_EXCL);
  }
  const { typescript } = JSON.parse(await readFile(join(kit, 'artifacts.json'), 'utf8'));
  await copyFile(join(kit, typescript.filename), join(target, 'vendor', typescript.filename), constants.COPYFILE_EXCL);
  const manifest = {
    name: 'my-ra3-bot', private: true, ra3Bot: { apiVersion: 1, displayName: basename(target) },
    scripts: { build: 'tsc', dev: 'npm run build && ra3-bot dist/bot.js', start: 'ra3-bot dist/bot.js' },
    dependencies, devDependencies: { typescript: 'file:vendor/' + typescript.filename },
  };
  const config = {
    compilerOptions: { strict: true, module: 'Node16', target: 'ES2023', rootDir: 'src', outDir: 'dist' },
    include: ['src'],
  };
  for (const [file, content] of [['package.json', manifest], ['tsconfig.json', config]]) {
    await writeFile(join(target, file), JSON.stringify(content, null, 2) + '\n', { flag: 'wx' });
  }
  await writeFile(join(target, '.gitignore'), 'node_modules/\ndist/\n*.jsonl\n', { flag: 'wx' });
}
