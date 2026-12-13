import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createBot } from './bot-kit.mjs';
import { packKit } from './pack-kit.mjs';

if (!process.argv[2]) throw new Error('npm run pack:offline -- <新的 .tar.gz 路径>');
const output = resolve(process.argv[2]);
const temp = await mkdtemp(join(tmpdir(), 'ra3-release-'));
const kit = join(temp, 'kit');
const name = 'allied-baseline';
const root = join(temp, name);
try {
  await packKit(kit);
  await createBot(kit, root, name);
  await cp('benchmarks', join(root, 'benchmarks'), { recursive: true });
  await copyFile('LICENSE', join(root, 'LICENSE'));
  const guide = (await readFile('packages/sdk/README.md', 'utf8'))
    .replaceAll('../../examples/allied-baseline/src/bot.ts', 'src/bot.ts')
    .replaceAll('../../examples/custom-manager/src/bot.ts', 'custom-manager.ts')
    .replaceAll('../../apps/README.md#版本与迁移', 'README.md#判读结果');
  await writeFile(join(root, 'SDK.md'), guide);
  await copyFile(join(kit, 'custom-manager.ts'), join(root, 'custom-manager.ts'));
  await copyFile('benchmarks/README.md', join(root, 'README.md'));
  execFileSync(process.execPath, [process.env.npm_execpath, 'install', '--offline', '--ignore-scripts',
    '--package-lock-only', '--no-audit', '--no-fund'], { cwd: root });
  await mkdir(dirname(output), { recursive: true });
  const fd = openSync(output, 'wx');
  try {
    execFileSync('tar', ['-czf', '-', '-C', temp, name], { stdio: ['ignore', fd, 'inherit'] });
  } finally { closeSync(fd); }
  const digest = createHash('sha256').update(await readFile(output)).digest('hex');
  await writeFile(output + '.sha256', digest + '  ' + basename(output) + '\n', { flag: 'wx' });
  console.log('离线项目', output, digest);
} finally {
  await rm(temp, { recursive: true });
}
