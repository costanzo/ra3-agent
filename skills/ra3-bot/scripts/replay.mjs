import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [, , file, entry = 'dist/bot.js', ...extra] = process.argv;
if (!file || extra.length) throw new Error('node replay.mjs <录制.jsonl> [编译入口.js]');
const runner = resolve('node_modules/@ra3-agent/runner');
const { bin } = JSON.parse(readFileSync(join(runner, 'package.json'), 'utf8'));
const child = spawn(process.execPath, [join(runner, bin['ra3-bot']), resolve(entry), '--replay', resolve(file)], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
const finished = once(child, 'close');
const proposals = {};
const feedback = {};
const summary = { frames: 0, matched: 0, changed: 0, unscored: 0, proposals, feedback };
for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  const row = JSON.parse(line);
  summary.frames++;
  for (const { type } of row.actions) proposals[type] = (proposals[type] ?? 0) + 1;
  for (const { status } of row.feedback) feedback[status] = (feedback[status] ?? 0) + 1;
  if (row.matchesRecording === true) summary.matched++;
  else if (row.matchesRecording === false) {
    summary.changed++;
    summary.firstChange ??= { matchId: row.matchId, sequence: row.sequence };
  } else summary.unscored++;
}
const [code] = await finished;
if (code !== 0 || !summary.frames) throw new Error('离线回放失败或录制中没有决策帧');
console.log(JSON.stringify(summary));
