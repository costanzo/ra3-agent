import { closeSync, openSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Recording, Step } from '@runtime/bot/protocol';
import { Recorder } from '@runtime/bot/recorder';
import type { RecordingClip } from '../bot-api';
import { stat } from 'node:fs/promises';
import { replay, type ReplayFrame } from '@runtime/bot/replay';
import { simulate } from '@runtime/bot/scenario';

export function clipPath(directory: string, file: string) {
  if (!/^record-\d{13}-[a-f0-9-]{36}\.jsonl$/.test(file)) throw new Error('录制文件名无效。');
  return join(directory, file);
}

// Keep the live worker and its control lease. Only new, complete inputs can start a clip.
export class MatchRecorder {
  current?: RecordingClip;
  last?: RecordingClip;
  error?: string;
  private destination?: string;
  private sink?: Recorder;
  private generation = 0;

  constructor(private readonly publish: () => void) {}

  start(directory: string, matchId: string, botId: string) {
    if (this.current) throw new Error('请先结束当前录制。');
    const started = Date.now();
    const file = `record-${started}-${randomUUID()}.jsonl`;
    this.destination = clipPath(directory, file);
    this.current = { matchId, botId, started, file };
    this.error = undefined;
    this.publish();
  }

  // Each activation owns its terrain cache. A worker normally receives the map only once.
  writer() {
    const generation = ++this.generation;
    let terrain: Step['snapshot']['terrain'];
    return (row: Recording) => {
      if (generation !== this.generation) return;
      if ('snapshot' in row && !row.reuseTerrain) terrain = row.snapshot.terrain;
      const clip = this.current;
      if (!clip || !this.destination) return;
      const matchId =
        'snapshot' in row ? row.snapshot.matchId : row.type === 'arbitration' ? row.trace.matchId : row.matchId;
      if (clip.matchId !== matchId) return;
      const first = !this.sink;
      if (!this.sink) {
        if (!('snapshot' in row)) {
          if (row.type === 'match_end' || row.type === 'match_interrupted') this.close();
          return;
        }
        this.sink = new Recorder(() => {});
        try {
          this.sink.start(this.destination);
        } catch (error) {
          this.error = '无法保存录制 · ' + String(error);
          this.close();
          return;
        }
        if (row.reuseTerrain) row = { ...row, reuseTerrain: undefined, snapshot: { ...row.snapshot, terrain } };
      }
      this.sink.write?.(row);
      if (this.sink.error || ('type' in row && (row.type === 'match_end' || row.type === 'match_interrupted'))) {
        this.close();
      } else if (first) {
        this.last = clip;
        this.publish();
      }
    };
  }

  close() {
    if (!this.current) return;
    this.sink?.close();
    this.error = this.sink?.error ?? this.error;
    this.current = undefined;
    this.destination = undefined;
    this.sink = undefined;
    this.publish();
  }
}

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
  return readRecording(file, entry, cwd, summary);
}

export async function readRecording(file: string, entry?: string, cwd?: string, summary?: string) {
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
