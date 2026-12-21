import { closeSync, openSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { replay, type ReplayFrame } from '@runtime/bot/replay';
import { simulate } from '@runtime/bot/scenario';

export async function review(entry: string, file: string, cwd: string, generate: boolean) {
  let summary: string | undefined;
  if (generate) {
    const output = openSync(file, 'wx');
    try {
      const games = await simulate(entry, row => writeFileSync(output, JSON.stringify(row) + '\n'), false, cwd);
      summary = games
        .map(
          game =>
            game.matchId +
            ' · ' +
            (game.outcome === 'goal_met' ? '达到目标' : '未达目标') +
            ' · ' +
            game.structures +
            ' 座建筑 / ' +
            game.units +
            ' 个单位',
        )
        .join('　');
    } finally {
      closeSync(output);
    }
  }
  const info = await stat(file);
  if (!info.isFile() || info.size > 256 * 1024 * 1024) throw new Error('请选择 256 MiB 以内的 JSONL 录制。');
  const frames: ReplayFrame[] = [];
  let bytes = 0;
  await replay(
    entry,
    file,
    frame => {
      bytes += Buffer.byteLength(JSON.stringify(frame));
      if (frames.length >= 20000 || bytes > 64 * 1024 * 1024) throw new Error('回放过长，请使用独立 Runner 分析。');
      frames.push(frame);
    },
    cwd,
  );
  if (!frames.length) throw new Error('录制中没有可用的决策帧。');
  return { ok: true, frames, file, summary } as const;
}
