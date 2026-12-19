import { copyFile, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

// Keep local Markdown links usable when the distribution is moved off the source tree.
export async function verifyDocs(root) {
  let count = 0;
  for (const name of ['Guide.md', 'SDK.md', 'README.md']) {
    const file = join(root, name);
    const markdown = await readFile(file, 'utf8');
    for (const [, link] of markdown.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^https?:\/\//i.test(link)) continue;
      const [path, anchor] = decodeURIComponent(link).split('#');
      const target = path ? resolve(dirname(file), path) : file;
      const local = relative(root, target);
      if (isAbsolute(path) || isAbsolute(local) || local === '..' || local.startsWith('..' + sep)
        || !(await stat(target).catch(() => null))?.isFile()) throw new Error(name + ' 无效链接 ' + link);
      if (anchor) {
        const text = await readFile(target, 'utf8');
        if (!text.includes('id="' + anchor + '"') && !text.split(/\r?\n/).some(line =>
          /^#+ /.test(line) && line.replace(/^#+ /, '').toLowerCase().replaceAll(' ', '-') === anchor)) {
          throw new Error(name + ' 缺少锚点 ' + link);
        }
      }
      count++;
    }
  }
  return count;
}

export async function writeDocs(root, windows = false) {
  const source = path => new URL('../' + path, import.meta.url);
  const kit = 'resources/app/dist/kit/';
  const sdk = (await readFile(source('packages/sdk/README.md'), 'utf8'))
    .replaceAll('../../examples/allied-baseline/src/bot.ts', windows ? kit + 'allied-baseline.ts' : 'src/bot.ts')
    .replaceAll('../../examples/custom-manager/src/bot.ts', windows ? kit + 'custom-manager.ts' : 'custom-manager.ts')
    .replaceAll('../../docs/v1/verification.md#move06', 'Guide.md#move06')
    .replaceAll('../../apps/README.md#版本与迁移', 'Guide.md#migration');
  await copyFile(source('docs/v1/developer.md'), join(root, 'Guide.md'));
  await writeFile(join(root, 'SDK.md'), sdk);
  const intro = windows ? [
    '解压后双击 `RA3-Agent.exe`，在「对局」选择模式并点「准备对战」。保留整个目录。',
    '## 用户目录',
    '开发版和 Windows 版共用 `%USERPROFILE%\\.ra3-agent`。首次运行会合并旧的机器人、策略脚本和参谋配置到 `config`，旧文件保留。机器人项目、录制、报告和诊断分别默认放在 `bots`、`recordings`、`reports` 和 `diagnostics`。可通过 `RA3_AGENT_HOME` 指定独立的绝对路径，独立目录不导入默认用户的旧配置。模型密钥仍由系统安全存储保护。',
    '## 战局参谋',
    '在「设置」选择「仅本地提醒」，或点「添加模型」填写完整接口地址、模型 ID 和密钥。新模型默认使用 OpenAI Responses API，也可选 Chat Completions 和 Anthropic Messages。已有配置保留原协议。更换协议或地址后请重新填写密钥。本地回环服务可免密钥，远程需 HTTPS。启用模型会发送战局摘要，可能产生费用。重启后默认关闭。',
    '进入对局即可查看本地提醒和战局摘要，无需启动机器人。启用模型后可点「立即分析」，或等待定时与矿区受压触发。展开建议查看依据。需要保留结果时，请在退局或切换模型前从「战局摘要」导出本局分析。参谋只提供建议。',
  ].join('\n\n')
    : await readFile(source('benchmarks/README.md'), 'utf8');
  const skill = (windows ? kit : '.agents/') + 'skills/ra3-bot/SKILL.md';
  const links = '[开发者指南](Guide.md) · [SDK 参考](SDK.md) · [编程助手 Skill](' + skill + ')';
  await writeFile(join(root, 'README.md'), links + '\n\n' + intro + '\n');
  console.log('已核验包内链接', await verifyDocs(root));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , mode, root] = process.argv;
  if (root && mode === '--windows') await writeDocs(root, true);
  else if (root && mode === '--check') console.log('已核验解压目录链接', await verifyDocs(root));
  else throw new Error('需要 --windows 或 --check 和目录');
}
