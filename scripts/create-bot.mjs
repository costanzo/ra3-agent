import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createBot, templates } from './bot-kit.mjs';
import { packKit } from './pack-kit.mjs';

const [, , destination, example = 'hello-bot'] = process.argv;
if (!destination || !templates.includes(example)) {
  throw new Error('npm run create:bot -- <新目录> [' + templates.join('|') + ']');
}
const kit = await mkdtemp(join(tmpdir(), 'ra3-kit-'));
try {
  await packKit(kit);
  await createBot(kit, resolve(destination), example);
  console.log('已创建', resolve(destination), '。进入该目录后运行 npm install 和 npm run dev。');
} finally {
  await rm(kit, { recursive: true });
}
