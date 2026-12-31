import { tr } from '../i18n';
import { closeSync, openSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { compressRecording } from '@runtime/bot/compress-recording';
import type { Recording, Step } from '@runtime/bot/protocol';
import { Recorder } from '@runtime/bot/recorder';
import { isRecordingName, type RecordingClip } from '../bot-api';
import { lstat, stat } from 'node:fs/promises';
import { replay, ReplayError, type ReplayFrame } from '@runtime/bot/replay';
import { simulate } from '@runtime/bot/scenario';
import { ReplayBuilder } from '../replay-battle';

const maxRecordingBytes = 256 * 1024 * 1024;

export function clipPath(directory: string, file: string) {
  if (!isRecordingName(file)) throw new Error(tr('native.invalidRecordingFilename'));
  return join(directory, file);
}

function clipCandidates(directory: string, file: string) {
  const path = clipPath(directory, file);
  return file.endsWith('.br') ? [path] : [path, path + '.br'];
}

async function clipInfo(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
}

// History keeps the JSONL name. A closed clip is readable immediately, even
// while this or another match is being compressed in the background.
export async function readClip(directory: string, file: string) {
  for (const candidate of clipCandidates(directory, file)) {
    const info = await clipInfo(candidate);
    if (!info?.isFile()) continue;
    try {
      return await readRecording(candidate);
    } catch (error) {
      // Compression publishes the verified archive before removing the raw
      // file. Retry only if it disappeared between the check and opening it.
      if (candidate.endsWith('.br') || (await clipInfo(candidate))) throw error;
    }
  }
}

type AutoRecording = { directory: string; botId: string; mode: 'demo' | 'native' };

// Keep the live worker and its control lease. Only new, complete inputs can start a clip.
export class MatchRecorder {
  current?: RecordingClip;
  last?: RecordingClip;
  error?: string;
  private destination?: string;
  private sink?: Recorder;
  private generation = 0;
  private auto?: AutoRecording & { attemptedMatch?: string };
  private pending = Promise.resolve();

  constructor(private readonly publish: () => void) {}

  whenIdle() {
    return this.pending;
  }

  async trashClips(directory: string, files: string[], trash: (path: string) => Promise<void>) {
    // Resolve exactly the same files as playback. Never sweep the recordings directory.
    const groups = [...new Set(files)].map(file => {
      if (file.replace(/\.br$/, '') === this.current?.file)
        throw new Error(tr('native.stopRecordingBeforeDeletingThisClip'));
      return clipCandidates(directory, file);
    });
    await this.whenIdle();
    const targets = new Set<string>();
    for (const candidates of groups) {
      for (const path of candidates) {
        const info = await clipInfo(path);
        if (!info) continue;
        if (!info.isFile()) throw new Error(tr('native.unexpectedRecordingPathDeletionCanceled'));
        targets.add(path);
        break;
      }
    }
    for (const path of targets) {
      if (path === this.destination) throw new Error(tr('native.stopRecordingBeforeDeletingThisClip'));
      await trash(path);
    }
  }

  reset(auto?: AutoRecording) {
    this.generation++;
    this.close();
    this.auto = auto && { ...auto };
    this.error = undefined;
  }

  start(directory: string, matchId: string, botId: string) {
    if (this.current) throw new Error(tr('native.stopTheCurrentRecordingFirst'));
    const started = Date.now();
    const file = `record-${started}-${randomUUID()}.jsonl`;
    this.destination = clipPath(directory, file);
    this.current = { matchId, botId, started, file };
    this.error = undefined;
    this.publish();
  }

  // Each activation owns its terrain cache. A worker normally receives the map only once.
  writer(isCurrent: (matchId: string) => boolean = () => true) {
    const generation = ++this.generation;
    let terrain: Step['snapshot']['terrain'];
    return (row: Recording) => {
      if (generation !== this.generation) return;
      if ('snapshot' in row) {
        if (!row.reuseTerrain) terrain = row.snapshot.terrain;
        const { matchId, source } = row.snapshot;
        const auto = this.auto;
        if (auto && source === auto.mode && auto.attemptedMatch !== matchId && isCurrent(matchId)) {
          // Consume once, even if the user ends the clip or the disk write fails.
          auto.attemptedMatch = matchId;
          if (this.current && this.current.matchId !== matchId) this.close();
          if (!this.current) this.start(auto.directory, matchId, auto.botId);
        }
      }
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
        } catch {
          this.error = tr('native.couldNotSaveCheckTheRecordings');
          this.close();
          return;
        }
        if (row.reuseTerrain) row = { ...row, reuseTerrain: undefined, snapshot: { ...row.snapshot, terrain } };
      }
      this.sink.write?.(row);
      if (this.sink.error || ('type' in row && row.type === 'match_end')) {
        this.close();
      } else if ('type' in row && row.type === 'match_interrupted') {
        this.interrupt();
      } else if (first) {
        this.last = clip;
        this.publish();
      }
    };
  }

  interrupt() {
    // A reconnect can continue an active recording in a fresh, self-contained clip.
    if (this.current && this.auto?.attemptedMatch === this.current.matchId) this.auto.attemptedMatch = undefined;
    this.close();
  }

  close() {
    if (!this.current) return;
    this.sink?.close();
    if (this.sink?.error) this.error = tr('native.recordingInterruptedCheckTheRecordingsFolder');
    const file = this.destination;
    if (file && this.sink && !this.error) {
      // Serialize closed segments without blocking the next match or changing its recording state.
      this.pending = this.pending.then(async () => {
        try {
          await compressRecording(file, { replace: true });
        } catch (error) {
          console.warn(tr('native.compressionIncompleteTheOriginalRecordingIs'), error);
        }
      });
    }
    this.current = undefined;
    this.destination = undefined;
    this.sink = undefined;
    this.publish();
  }
}

export async function review(entry: string, file: string, cwd: string, generate: boolean) {
  let summary: string | undefined;
  if (generate) {
    if (/\.br$/i.test(file)) throw new Error(tr('native.saveSimulationsAsJsonlFiles'));
    const output = openSync(file, 'wx');
    try {
      const games = await simulate(entry, row => writeFileSync(output, JSON.stringify(row) + '\n'), false, cwd);
      summary = games
        .map(
          game =>
            game.matchId +
            ' · ' +
            (game.outcome === 'goal_met' ? tr('native.goalMet') : tr('native.goalMissed')) +
            ' · ' +
            game.structures +
            ' ' +
            tr('native.buildings') +
            ' ' +
            game.units +
            ' ' +
            tr('common.units'),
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
  if (!info.isFile() || info.size > maxRecordingBytes) throw new Error(tr('native.chooseARecordingUpTo256'));
  const frames: ReplayFrame[] = [];
  const builder = new ReplayBuilder();
  let bytes = 0;
  try {
    await replay(
      entry,
      file,
      (frame, snapshot) => {
        bytes += Buffer.byteLength(JSON.stringify(frame));
        bytes += builder.add(snapshot);
        if (frames.length >= 20000 || bytes > 64 * 1024 * 1024)
          throw new Error(tr('native.recordingTooLongUseTheStandalone'));
        frames.push(frame);
      },
      cwd,
      maxRecordingBytes,
    );
  } catch (error) {
    if (!(error instanceof ReplayError)) throw error;
    const detail = error.issue ? tr(`recording.${error.issue}`) : error.detail;
    throw new Error(tr('recording.line', { line: error.line, detail }));
  }
  if (!frames.length) throw new Error(tr('native.noUsableDecisionFramesInThis'));
  return { ok: true, frames, battles: builder.battles, file, summary } as const;
}
