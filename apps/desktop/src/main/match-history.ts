import { isDeepStrictEqual } from 'node:util';
import { readObservations, recordingFilesForDeletion, saveObservation, type RecordRow } from '../match-history';
import { ConfigFile } from './config-file';

// Only legacy storage permits partial recovery. Never rewrite a damaged archive with a subset.
function parseRows(value: unknown, recover = false) {
  const valid = readObservations(value);
  const rows = valid.filter((row, i) => valid.findIndex(r => r.id === row.id && r.source === row.source) === i);
  if (!recover && (!Array.isArray(value) || value.length !== rows.length)) throw new Error('对战记录格式无效。');
  return rows;
}

export class MatchHistory {
  private readonly file: ConfigFile;
  private rows?: RecordRow[];
  private pending = Promise.resolve();

  constructor(
    path: string,
    private readonly importLegacy: boolean,
  ) {
    this.file = new ConfigFile(path);
  }

  private enqueue<T>(task: () => Promise<T>) {
    const result = this.pending.then(task);
    this.pending = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  flush() {
    return this.pending;
  }

  load(legacy: unknown) {
    return this.enqueue(async () => {
      this.rows = undefined;
      const saved = await this.file.read(text => parseRows(JSON.parse(text)));
      if (saved === undefined && this.importLegacy && typeof legacy === 'string') {
        let source: unknown;
        try {
          source = JSON.parse(legacy);
        } catch {
          // Keep unreadable legacy data for recovery without blocking new matches.
        }
        const records = parseRows(source, true);
        const migrated = Array.isArray(source) && records.length === source.length;
        if (records.length || migrated) await this.commit(records);
        else this.rows = [];
        return { records, migrated, incomplete: !migrated };
      }
      this.rows = saved ?? [];
      return { records: this.rows, migrated: false };
    });
  }

  archive(segment: unknown) {
    return this.enqueue(async () => {
      if (!this.rows) throw new Error('对战记录尚未加载。');
      const [row] = parseRows([segment]);
      return this.commit(saveObservation(this.rows, row));
    });
  }

  // Resolve the renderer's selection against the actual saved rows before asking for confirmation.
  prepareDeletion(selection: unknown) {
    if (!this.rows) throw new Error('对战记录尚未加载。');
    const requested = parseRows(selection);
    const selected = this.rows.filter(row => requested.some(item => isDeepStrictEqual(item, row)));
    if (!selected.length || selected.length !== requested.length) throw new Error('对战记录已变化，请重试。');
    const files = recordingFilesForDeletion(this.rows, selected);
    return {
      files,
      remove: (recycle?: (files: string[]) => Promise<void>) =>
        this.enqueue(async () => {
          // Archiving continues while the dialog is open. Preserve new and reconnected matches.
          const current = this.rows;
          if (!current || selected.some(row => !current.includes(row))) throw new Error('对战记录已变化，请重试。');
          const targets = recordingFilesForDeletion(current, selected);
          if (recycle && targets.some(file => !files.includes(file))) throw new Error('关联录制已变化，请重试。');
          return this.commit(
            current.filter(row => !selected.includes(row)),
            recycle && targets.length ? () => recycle(targets) : undefined,
          );
        }),
    };
  }

  private async commit(rows: RecordRow[], beforeCommit?: () => Promise<void>) {
    await this.file.write(JSON.stringify(rows, null, 2) + '\n', beforeCommit);
    this.rows = rows;
    return rows;
  }
}
