import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPackages, buildScripts, copySkill, packages, templateFiles, templates } from './bot-kit.mjs';
import { readProjectMetadata } from './bot-metadata.mjs';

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
  artifacts.templates = {};
  for (const template of templates) {
    const metadata = await readProjectMetadata(join(cwd, 'examples', template));
    if (!metadata) throw new Error('模板缺少 bot.json，' + template);
    const { name, description, faction, tags, apiVersion } = metadata;
    artifacts.templates[template] = { name, description, faction, tags, apiVersion };
    for (const [source, packed] of templateFiles(template)) {
      // The combined-arms templates reuse infantry modules already packaged above.
      // A generated project gets its own flat, editable copy of those modules.
      const shared = template === 'allied-air-rush' || template === 'allied-armored-push';
      if (shared && dirname(packed) === 'allied-infantry-rush') continue;
      await mkdir(dirname(join(kit, packed)), { recursive: true });
      const file = join(cwd, 'examples', template, 'src', source);
      if (shared) {
        const content = await readFile(file, 'utf8');
        await writeFile(join(kit, packed), content.replaceAll('../../allied-infantry-rush/src/', './'));
      } else await copyFile(file, join(kit, packed));
    }
  }
  await writeFile(join(kit, 'artifacts.json'), JSON.stringify(artifacts));
}
