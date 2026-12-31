import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { discoverExamples } from './examples.mjs';
import { createBot } from './bot-kit.mjs';
import { packKit } from './pack-kit.mjs';
import { appPaths } from '../../scripts/app-paths.mjs';

const [, , destination, example = 'hello-bot'] = process.argv;
const templates = (await discoverExamples('examples')).map(o=>o.id);
if (destination === '' || !templates.includes(example)) {
  throw new Error('npm run create:bot -- [新目录] [' + templates.join('|') + ']');
}
const target = destination ? resolve(destination) : join(appPaths().bots, 'my-ra3-bot');
if (!destination) await mkdir(resolve(target, '..'), { recursive: true, mode: 0o700 });
const kit = await mkdtemp(join(tmpdir(), 'ra3-kit-'));
try {
  await packKit(kit);
  await createBot(kit, target, example);
  console.log('已创建', target, '。进入该目录后运行 npm install --offline 和 npm test。实时对战请用桌面端打开项目。');
} finally {
  await rm(kit, { recursive: true });
}
