import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

async function readOptional(path: string) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

// The two desktop builds can be open at once. Reserve the temporary file before
// checking the previous contents so a stale instance cannot replace a newer edit.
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
      this.readError = new Error(`无法读取配置文件 ${this.path}。原文件已保留，请修复文件或从备份恢复后重启应用。`);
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
          throw new Error(basename(this.path) + ' 已在其他窗口修改，请重启后重试。');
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
