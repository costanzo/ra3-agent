import { tr } from '../i18n';
import { isDeepStrictEqual } from 'node:util';
import { readObservations, recordingFilesForDeletion, saveObservation, type RecordRow } from '../match-history';
import { ConfigFile } from './config-file';

function parseRows(value: unknown) {
  const rows = readObservations(value);
  if (rows.some((row, i) => rows.findIndex(r => r.id === row.id && r.source === row.source) !== i))
    throw new Error(tr('native.duplicateMatchRecord'));
  return rows;
}

export class MatchHistory {
  private readonly file: ConfigFile;
  private rows?: RecordRow[];
  private pending = Promise.resolve();

  constructor(path: string) {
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

  load() {
    return this.enqueue(async () => {
      this.rows = undefined;
      this.rows = (await this.file.read(text => parseRows(JSON.parse(text)))) ?? [];
      return this.rows;
    });
  }

  archive(segment: unknown) {
    return this.enqueue(async () => {
      if (!this.rows) throw new Error(tr('native.matchHistoryHasNotLoadedYet'));
      const [row] = parseRows([segment]);
      return this.commit(saveObservation(this.rows, row));
    });
  }

  // Resolve the renderer's selection against the actual saved rows before asking for confirmation.
  prepareDeletion(selection: unknown) {
    if (!this.rows) throw new Error(tr('native.matchHistoryHasNotLoadedYet'));
    const requested = parseRows(selection);
    const selected = this.rows.filter(row => requested.some(item => isDeepStrictEqual(item, row)));
    if (!selected.length || selected.length !== requested.length)
      throw new Error(tr('native.matchHistoryChangedTryAgain'));
    const files = recordingFilesForDeletion(this.rows, selected);
    return {
      files,
      remove: (recycle?: (files: string[]) => Promise<void>) =>
        this.enqueue(async () => {
          // Archiving continues while the dialog is open. Preserve new and reconnected matches.
          const current = this.rows;
          if (!current || selected.some(row => !current.includes(row)))
            throw new Error(tr('native.matchHistoryChangedTryAgain'));
          const targets = recordingFilesForDeletion(current, selected);
          if (recycle && targets.some(file => !files.includes(file)))
            throw new Error(tr('native.linkedRecordingsChangedTryAgain'));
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
