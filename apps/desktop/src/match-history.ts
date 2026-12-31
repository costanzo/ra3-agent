import { tr } from './i18n';
import { isRecordingName, type RecordingClip } from './bot-api';
import type { Status } from './feed';

export interface RecordRow {
  id: string;
  clips?: RecordingClip[];
  bot: string;
  map: string;
  source: Status['source'];
  started: number;
  elapsed: number;
  interrupted: boolean;
}

// A recording referenced by a retained row must stay playable, even if one
// reference uses the original JSONL name and another uses the archive name.
export function recordingFilesForDeletion(records: RecordRow[], selected: RecordRow[]) {
  const files = new Map<string, string>();
  const kept = new Set<string>();
  for (const row of records) {
    const deleting = selected.includes(row);
    for (const { file } of row.clips ?? []) {
      if (!isRecordingName(file)) continue;
      const key = file.replace(/\.br$/, '');
      if (!deleting) kept.add(key);
      else if (file === key || !files.has(key)) files.set(key, file);
    }
  }
  for (const key of kept) files.delete(key);
  return [...files.values()];
}

const fields = new Set(['id', 'bot', 'map', 'source', 'started', 'elapsed', 'interrupted', 'clips']);
const clipFields = new Set(['file', 'matchId', 'botId', 'started']);

export function readObservations(records: unknown): RecordRow[] {
  if (
    !Array.isArray(records) ||
    records.length > 30 ||
    !records.every(
      r =>
        typeof r?.id === 'string' &&
        Object.keys(r).every(key => fields.has(key)) &&
        typeof r.bot === 'string' &&
        typeof r.map === 'string' &&
        Number.isFinite(r.started) &&
        Number.isFinite(r.elapsed) &&
        typeof r.interrupted === 'boolean' &&
        (r.source === 'demo' || r.source === 'native') &&
        (r.clips === undefined ||
          (Array.isArray(r.clips) &&
            r.clips.every(
              (clip: RecordingClip) =>
                clip?.matchId === r.id &&
                Object.keys(clip).every(key => clipFields.has(key)) &&
                isRecordingName(clip.file) &&
                typeof clip.botId === 'string' &&
                Number.isFinite(clip.started),
            ))),
    )
  )
    throw new Error(tr('native.invalidMatchHistoryFormat'));
  return records;
}

// The live tracker resets on disconnect. Only archived segments share an observation clock.
export function saveObservation(records: RecordRow[], segment: RecordRow): RecordRow[] {
  const previous = records.find(item => item.source === segment.source && item.id === segment.id);
  if (!previous) return [segment, ...records].slice(0, 30);
  const merged = {
    ...segment,
    bot: segment.bot === '手动对局' ? previous.bot : segment.bot,
    map: segment.map === '对局地图' ? previous.map : segment.map,
    started: previous.started,
    elapsed: previous.elapsed + segment.elapsed,
    interrupted: previous.interrupted || segment.interrupted,
  };
  if (previous.clips?.length) {
    const clips = new Map([...previous.clips, ...(segment.clips ?? [])].map(clip => [clip.file, clip]));
    merged.clips = [...clips.values()];
  }
  return [merged, ...records.filter(item => item !== previous)].slice(0, 30);
}
