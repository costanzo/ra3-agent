import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const templates = ['hello-bot', 'sentry-bot', 'production-bot', 'custom-manager', 'allied-baseline', 'allied-infantry-rush', 'allied-air-rush', 'allied-armored-push'];
export const packages = ['@ra3-agent/sdk', '@ra3-agent/runner'];
export const buildPackages = ['typescript', 'esbuild-wasm'];
export const buildScripts = ['bot-metadata.mjs', 'bot-kit-build.mjs'];

// Keep the original single-file kit paths stable, including those linked by the offline guide.
export function templateFiles(example) {
  if (example === 'allied-armored-push') {
    const local = ['bot', 'economy', 'column', 'targets'].map(name => [name + '.ts', join(example, name + '.ts')]);
    const shared = templateFiles('allied-infantry-rush').filter(([file]) =>
      ['config.ts', 'intelligence.ts', 'movement.ts', 'towers.ts', 'weapons.ts'].includes(file));
    return [...local, ...shared];
  }
  if (example === 'allied-air-rush') {
    const local = ['bot', 'air', 'ground', 'cover', 'economy', 'threats'].map(name => [name + '.ts', join(example, name + '.ts')]);
    const shared = templateFiles('allied-infantry-rush').filter(([file]) =>
      !['bot.ts', 'construction.ts', 'production.ts', 'squads.ts', 'cleanup.ts'].includes(file));
    return [...local, ...shared];
  }
  if (example !== 'allied-infantry-rush') return [['bot.ts', example + '.ts']];
  return ['bot', 'config', 'construction', 'production', 'intelligence', 'scout', 'squads', 'combat', 'weapons',
    'movement', 'towers', 'evasion', 'response', 'cleanup', 'targeting']
    .map(name => [name + '.ts', join(example, name + '.ts')]);
}

async function readArtifacts(kit) {
  return JSON.parse(await readFile(join(kit, 'artifacts.json'), 'utf8'));
}

async function copyPackages(kit, vendor, artifacts, names) {
  await mkdir(vendor, { recursive: true });
  const dependencies = {};
  for (const name of names) {
    const { filename } = artifacts[name];
    await copyFile(join(kit, filename), join(vendor, filename), constants.COPYFILE_EXCL);
    dependencies[name] = 'file:vendor/' + filename;
  }
  return dependencies;
}

// Desktop dependency upgrades affect the SDK and Runner only.
export async function installKit(kit, vendor) {
  return copyPackages(kit, vendor, await readArtifacts(kit), packages);
}

// Only copy the authoring resources. A standalone skill can itself contain the entire kit.
export async function copySkill(source, destination) {
  const files = [
    'SKILL.md', 'agents/openai.yaml', 'scripts/create.mjs', 'scripts/probe.mjs', 'scripts/replay.mjs',
    'references/production.md', 'references/tactics.md', 'references/testing.md',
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
  const artifacts = await readArtifacts(kit);
  const vendor = join(target, 'vendor');
  const dependencies = await copyPackages(kit, vendor, artifacts, packages);
  const devDependencies = await copyPackages(kit, vendor, artifacts, buildPackages);
  await copySkill(skill, join(target, '.agents/skills/ra3-bot'));
  await mkdir(join(target, 'src'));
  for (const [source, packed] of templateFiles(example)) {
    await copyFile(join(kit, packed), join(target, 'src', source), constants.COPYFILE_EXCL);
  }
  for (const file of buildScripts) {
    await copyFile(join(kit, file), join(vendor, file), constants.COPYFILE_EXCL);
  }
  await copyFile(join(kit, 'bot.schema.json'), join(target, 'bot.schema.json'), constants.COPYFILE_EXCL);
  const { name, ...defaults } = artifacts.templates[example];
  const metadata = {
    $schema: './bot.schema.json',
    id: randomUUID(),
    name: Array.from(basename(target).replace(/[\u0000-\u001f]/g, ' ').trim()).slice(0, 100).join('') || name,
    version: '0.1.0',
    ...defaults,
  };
  const manifest = {
    name: 'my-ra3-bot', private: true, ra3Bot: { entry: 'dist/bot.js' },
    scripts: {
      build: 'tsc && node vendor/bot-kit-build.mjs',
      bundle: 'tsc --noEmit && node vendor/bot-kit-build.mjs --bundle',
      dev: 'npm run build && ra3-bot dist/bot.js',
      start: 'ra3-bot dist/bot.js',
    },
    dependencies, devDependencies,
  };
  const config = {
    compilerOptions: { strict: true, module: 'Node16', target: 'ES2023', rootDir: 'src', outDir: 'dist' },
    include: ['src'],
  };
  for (const [file, content] of [['bot.json', metadata], ['package.json', manifest], ['tsconfig.json', config]]) {
    await writeFile(join(target, file), JSON.stringify(content, null, 2) + '\n', { flag: 'wx' });
  }
  await writeFile(join(target, '.gitignore'), 'node_modules/\ndist/\n*.jsonl\n', { flag: 'wx' });
}
