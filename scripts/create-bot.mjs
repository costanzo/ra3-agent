import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const [, , destination, example = 'hello-bot'] = process.argv;
const examples = ['hello-bot', 'sentry-bot', 'production-bot', 'custom-manager', 'allied-baseline'];
if (!destination || !examples.includes(example)) {
  throw new Error('npm run create:bot -- <新目录> [' + examples.join('|') + ']');
}

const target = resolve(destination);
const vendor = join(target, 'vendor');
await mkdir(target);
await mkdir(vendor);
await mkdir(join(target, 'src'));
const dependencies = {};
for (const name of ['@ra3-agent/sdk', '@ra3-agent/runner']) {
  const packed = execFileSync(process.execPath, [
    process.env.npm_execpath, 'pack', '--workspace', name, '--json', '--pack-destination', vendor,
  ], { encoding: 'utf8' });
  const [artifact] = JSON.parse(packed);
  dependencies[name] = 'file:vendor/' + artifact.filename;
}
await copyFile(join('examples', example, 'src/bot.ts'), join(target, 'src/bot.ts'));
const manifest = {
  name: 'my-ra3-bot',
  private: true,
  scripts: { build: 'tsc', dev: 'npm run build && ra3-bot dist/bot.js', start: 'ra3-bot dist/bot.js' },
  dependencies,
  devDependencies: { typescript: '5.9.3' },
};
const config = {
  compilerOptions: { strict: true, module: 'Node16', target: 'ES2023', rootDir: 'src', outDir: 'dist' },
  include: ['src'],
};
for (const [file, content] of [['package.json', manifest], ['tsconfig.json', config]]) {
  await writeFile(join(target, file), JSON.stringify(content, null, 2) + '\n');
}
await writeFile(join(target, '.gitignore'), 'node_modules/\ndist/\n*.jsonl\n');
console.log('已创建', target, '。进入该目录后运行 npm install 和 npm run dev。');
