import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const kit = new URL('../assets/kit/', import.meta.url);
const factory = new URL('bot-kit.mjs', kit);
if (!existsSync(factory)) {
  throw new Error('当前为项目版 Skill。已有项目直接编辑 src/bot.ts，新建请使用离线完整版或仓库的 npm --prefix framework run create:bot。');
}
const { createBot, listExamples } = await import(factory);
const templates = Object.keys(listExamples(fileURLToPath(kit)).templates);
const [, , target, template = 'hello-bot', ...extra] = process.argv;
if (!target || !templates.includes(template) || extra.length) {
  throw new Error('node create.mjs <新目录> [' + templates.join('|') + ']');
}
await createBot(fileURLToPath(kit), resolve(target), template, fileURLToPath(new URL('../', import.meta.url)));
console.log(
  '已创建',
  resolve(target),
  '。进入项目后运行 npm install --offline --no-audit --no-fund 和 npm run build。',
);
