import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Recording } from '../../runtime/src/bot/protocol';
import type { Snapshot } from '../../sdk/src';
import { validTerrain } from '../../sdk/src/terrain';

export interface RecordedObservation {
  snapshot: Snapshot;
  start?: boolean;
  resetEvents?: boolean;
  discarded?: boolean;
}

class RecordingError extends Error {}

function checkSnapshot(s: Snapshot) {
  if (
    !s ||
    typeof s !== 'object' ||
    'world' in s ||
    typeof s.matchId !== 'string' ||
    !s.matchId ||
    !Number.isSafeInteger(s.sequence) ||
    !Number.isFinite(s.capturedAt) ||
    !s.economy ||
    !s.capabilities ||
    ![s.observedUnits, s.units, s.enemies, s.buildings, s.producers, s.yards, s.structures].every(Array.isArray) ||
    !s.producers.every(item => item?.queue === null || Array.isArray(item?.queue)) ||
    !s.yards.every(item => Array.isArray(item?.queue) && item.queue.every(q => q && typeof q === 'object')) ||
    ![...s.observedUnits, ...s.units, ...s.enemies, ...s.buildings].every(
      item => Number.isFinite(item?.position?.x) && Number.isFinite(item.position.y),
    )
  )
    throw new RecordingError('无效的战局快照');
}

/** Only a decision's disposition is read ahead. No Bot, arbitration data or later feedback enters the observation. */
export async function* readRecording(file: string): AsyncGenerator<RecordedObservation> {
  const stream = createReadStream(file);
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let matchId: string | undefined;
  let terrain: Snapshot['terrain'];
  let pending: RecordedObservation | undefined;
  let lineNumber = 0;
  try {
    for await (const line of lines) {
      lineNumber++;
      if (!line.trim()) continue;
      const row: Recording = JSON.parse(line);
      if (!row || typeof row !== 'object') throw new RecordingError('无效记录');
      if ('type' in row && (row.type === 'arbitration' || row.type === 'discarded')) {
        const key = row.type === 'arbitration' ? row.trace : row;
        if (!pending || key?.matchId !== matchId || key.sequence !== pending.snapshot.sequence) {
          throw new RecordingError('仲裁或失效记录与快照不匹配');
        }
        if (row.type === 'discarded') pending.discarded = true;
        yield pending;
        pending = undefined;
        continue;
      }
      // Legacy recordings can omit arbitration rows, including the last one.
      if (pending) yield pending;
      pending = undefined;
      if ('type' in row) {
        if ((row.type !== 'match_end' && row.type !== 'match_interrupted') || !matchId || matchId !== row.matchId) {
          throw new RecordingError('无效的对局边界');
        }
        terrain = undefined;
        matchId = undefined;
        continue;
      }
      const { snapshot } = row;
      checkSnapshot(snapshot);
      const start = matchId !== snapshot.matchId;
      if (start) terrain = undefined;
      matchId = snapshot.matchId;
      // Even a discarded decision can carry the only copy of this match's terrain.
      if (row.reuseTerrain) {
        if (!terrain) throw new RecordingError('缺少本局初始地形');
      } else {
        terrain = snapshot.terrain;
        if (terrain && !validTerrain(terrain)) throw new RecordingError('无效地形');
      }
      pending = { snapshot: { ...snapshot, terrain }, start, resetEvents: row.resetEvents };
    }
    if (pending) yield pending;
  } catch (error) {
    // A parser error can contain a fragment of the user's recording or an absolute path.
    const reason = error instanceof RecordingError ? error.message : '无法读取记录';
    throw new Error(`录制第 ${lineNumber} 行 · ${reason}`);
  } finally {
    lines.close();
    stream.destroy();
  }
}
