import { readFile, stat, writeFile } from 'node:fs/promises';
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
  const sdk = (await readFile(source('framework/sdk/README.md'), 'utf8'))
    .replaceAll('../examples/allied-baseline/src/bot.ts', windows ? kit + 'sources/allied-baseline/bot.ts' : 'src/bot.ts')
    .replaceAll('../examples/custom-manager/src/bot.ts', windows ? kit + 'sources/custom-manager/bot.ts' : 'custom-manager.ts')
    .replaceAll('../../docs/v1/verification.md#move06', 'Guide.md#move06')
    .replaceAll('../../apps/README.md#版本与依赖', 'Guide.md#dependencies');
  const guide = (await readFile(source('docs/v1/developer.md'), 'utf8'))
    .replaceAll('](../../framework/sdk/README.md#', '](SDK.md#');
  await writeFile(join(root, 'Guide.md'), guide);
  await writeFile(join(root, 'SDK.md'), sdk);
  const intro = windows ? [
    '完整解压后双击 `RA3-Agent.exe`，应用会自动准备对局。想在没有游戏时试用，请在「设置 → 游戏」打开「演示模式」。回到「对战中心」选机器人，点「准备对战」。「开局自动指挥」默认勾选并记住选择，取消勾选后仅观察。',
    '在「设置 → 外观 → 界面语言」（Settings → Appearance → Language）选择「跟随系统」、简体中文或 English。切换立即生效，下次启动会记住选择。新发起的参谋请求使用当前界面语言，历史建议和回答保留原文。',
    '准备前勾选「开局自动录制」，机器人运行期间每局单独保存决策和回执。仅观察也能录制。每段结束后自动压缩为 `.jsonl.br`，同格式的未压缩 `.jsonl` 也可直接打开。退局后在「对战记录」点「回放」进入独立复盘页。鼠标移到地图标记上查看单位或建筑，点击播报或曲线定位到对应时刻。按 Esc 返回列表。',
    '「战场数据 → 单位 → 操作」可选择移动方式、编排路径点和协同计划、设置巡逻或队形，也可立即停止、散开。「战场数据 → 建筑」展开生产建筑可设集结点。原生新指令待实机验收，更新前请完全退出游戏。',
    '「指挥中心 → 框选编组」可在桌面地图拖框选择最多 32 个己方单位。按 Ctrl + 数字保存，再按数字选回。选择移动、行进攻击或指定攻击后点地图，也可选择停止、散开或切换姿态。启用自动指挥后点「确认下达」会手动接管这些单位。桌面编号在切局时清空，与游戏和脚本的编号各自独立。',
    '点「停止机器人」后仍可手动操作本局。点底栏「结束演示」即可切回实机。切换模式会停止机器人和录制，并记住选择。',
    '## 用户目录',
    '开发版和 Windows 版共用 `%USERPROFILE%\\.ra3-agent`。桌面端从该目录的 `config` 读取配置。机器人项目、录制、报告和诊断分别默认放在 `bots`、`recordings`、`reports` 和 `diagnostics`。可通过 `RA3_AGENT_HOME` 指定独立的绝对路径。模型密钥由系统安全存储保护。',
    '同一用户目录只打开一个桌面端。再次启动会唤醒当前窗口，机器人和录制保持运行。请先退出旧版再启动新版。默认用户目录下的 `history/matches.json` 保存最近 30 局的摘要及回放入口。备份时请一起复制该文件和录制目录。',
    '## 战局参谋',
    '在「设置 → 战局参谋」点「添加模型」，选择服务商和模型 ID，填写密钥后保存并启用。使用自定义服务时选择协议并填写完整接口地址和模型 ID。远程服务需 HTTPS 和密钥，本地回环可免密钥。更换协议或地址后请重新填写密钥。桌面端统一使用 JSON。',
    '在指挥中心的「战局参谋」下拉框直接切换已保存的模型或选择「关闭」。应用记住上次生效的选择。启用模型后将自动发送战局摘要，提问时还会发送本次问题，可能产生费用。关闭后仍可用编组按钮下令。',
    '提问和「立即分析」、自动分析共用 10 秒间隔和本局预算。「战局摘要 → 导出本局分析」只保存分析建议，不含对话。编组任务查询与明确指令在本地处理，下令仍需启用指挥并手动确认。模型回复不会触发指令。',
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
