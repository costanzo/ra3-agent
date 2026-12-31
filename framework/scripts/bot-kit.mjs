import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { constants, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const packages = ['@ra3-agent/sdk'];
export const buildPackages = ['typescript', 'esbuild-wasm'];
export const buildScripts = ['bot-metadata.mjs', 'bot-kit-build.mjs'];
export const offlineScripts = {
  check: 'tsc --noEmit',
  test: 'npm run build && ra3-bot dist/bot.js --simulate',
  replay: 'ra3-bot dist/bot.js --replay',
  benchmark: 'ra3-bot dist/bot.js --benchmark',
};

export function validExampleId(id) {
  return (
    typeof id === 'string' &&
    /^[a-z0-9][a-z0-9_-]*$/.test(id) &&
    !['index', 'bot-worker', 'advisor-worker', 'constructor', 'prototype', 'con', 'prn', 'aux', 'nul'].includes(id) &&
    !/^(com|lpt)[1-9]$/.test(id)
  );
}

export function listExamples(kit) {
  const { templates, builtins } = JSON.parse(readFileSync(join(kit, 'artifacts.json'), 'utf8'));
  if (
    !templates ||
    !Object.keys(templates).every(validExampleId) ||
    !Array.isArray(builtins) ||
    new Set(builtins).size !== builtins.length ||
    !builtins.every(id => validExampleId(id) && Object.hasOwn(templates, id))
  )
    throw new Error('机器人目录无效');
  return { templates, builtins };
}

function sourceFiles(artifacts, id) {
  const pairs = artifacts.sources?.[id];
  const valid = path =>
    typeof path === 'string' &&
    path.endsWith('.ts') &&
    path.split('/').every(part => /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(part));
  if (
    !Array.isArray(pairs) ||
    !pairs.every(
      pair =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        valid(pair[0]) &&
        valid(pair[1]) &&
        pair[1] === 'sources/' + id + '/' + pair[0],
    ) ||
    !pairs.some(([file]) => file === 'bot.ts')
  )
    throw new Error('机器人模板文件无效');
  return pairs;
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

// The desktop upgrades the SDK independently of the project's build tools.
export async function installKit(kit, vendor) {
  return copyPackages(kit, vendor, await readArtifacts(kit), packages);
}

// Only copy the authoring resources. A standalone skill can itself contain the entire kit.
export async function copySkill(source, destination) {
  const files = [
    'SKILL.md',
    'agents/openai.yaml',
    'scripts/create.mjs',
    'scripts/probe.mjs',
    'scripts/replay.mjs',
    'references/production.md',
    'references/tactics.md',
    'references/testing.md',
  ];
  for (const name of files) {
    const file = join(destination, name);
    await mkdir(dirname(file), { recursive: true });
    await copyFile(join(source, name), file);
  }
}

export async function createBot(kit, target, example, skill = join(kit, 'skills/ra3-bot')) {
  const artifacts = await readArtifacts(kit);
  if (!validExampleId(example) || !Object.hasOwn(artifacts.templates, example)) throw new Error('未知的 Bot 模板');
  const files = sourceFiles(artifacts, example);
  // Reserve the name exclusively. Never merge with or clean up a pre-existing directory.
  try {
    await mkdir(target);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('目标目录已存在，请换一个新目录名。');
    throw error;
  }
  const vendor = join(target, 'vendor');
  const dependencies = await copyPackages(kit, vendor, artifacts, packages);
  const devDependencies = await copyPackages(kit, vendor, artifacts, buildPackages);
  await copySkill(skill, join(target, '.agents/skills/ra3-bot'));
  await mkdir(join(target, 'src'));
  for (const [source, packed] of files) {
    await mkdir(dirname(join(target, 'src', source)), { recursive: true });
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
    name:
      Array.from(
        basename(target)
          .replace(/[\u0000-\u001f]/g, ' ')
          .trim(),
      )
        .slice(0, 100)
        .join('') || name,
    version: '0.1.0',
    ...defaults,
  };
  const manifest = {
    name: 'my-ra3-bot',
    private: true,
    ra3Bot: { entry: 'dist/bot.js' },
    scripts: {
      build: 'tsc && node vendor/bot-kit-build.mjs',
      bundle: 'tsc --noEmit && node vendor/bot-kit-build.mjs --bundle',
      ...offlineScripts,
    },
    dependencies,
    devDependencies,
  };
  const config = {
    compilerOptions: { strict: true, module: 'Node16', target: 'ES2023', rootDir: 'src', outDir: 'dist' },
    include: ['src'],
  };
  for (const [file, content] of [
    ['bot.json', metadata],
    ['package.json', manifest],
    ['tsconfig.json', config],
  ]) {
    await writeFile(join(target, file), JSON.stringify(content, null, 2) + '\n', { flag: 'wx' });
  }
  await writeFile(join(target, '.gitignore'), 'node_modules/\ndist/\n*.jsonl\n', { flag: 'wx' });
}
