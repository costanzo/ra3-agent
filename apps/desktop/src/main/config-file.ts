import { tr } from '../i18n';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

async function readOptional(path: string) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

// External edits or older desktop builds can still change the same file.
// Reserve the temporary file before checking for a stale write.
export class ConfigFile {
  private previous?: string;
  private readError?: Error;

  constructor(private readonly path: string) {}

  async read<T>(parse: (text: string) => T): Promise<T | undefined> {
    try {
      const text = await readOptional(this.path);
      const value = text === undefined ? undefined : parse(text);
      this.previous = text;
      this.readError = undefined;
      return value;
    } catch {
      // A corrupt file must never become the baseline for replacing it with defaults.
      this.readError = new Error(tr('native.cannotReadConfig', { path: this.path }));
      throw this.readError;
    }
  }

  assertWritable() {
    if (this.readError) throw this.readError;
  }

  async write(text: string, beforeCommit?: () => Promise<void>) {
    this.assertWritable();
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = this.path + '.tmp';
    const handle = await open(temp, 'wx', 0o600);
    try {
      try {
        if ((await readOptional(this.path)) !== this.previous) {
          throw new Error(basename(this.path) + ' ' + tr('native.changedInAnotherWindowRestartThe'));
        }
        await handle.writeFile(text, 'utf8');
      } finally {
        await handle.close();
      }
      // Keep the reservation while recycling clips. A stale list must never remove files.
      await beforeCommit?.();
      await rename(temp, this.path);
      this.previous = text;
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
}
