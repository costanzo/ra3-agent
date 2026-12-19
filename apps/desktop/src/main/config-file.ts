import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

export async function readOptional(path: string) {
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

  constructor(private readonly path: string) {}

  async read() {
    this.previous = await readOptional(this.path);
    return this.previous;
  }

  async write(text: string) {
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
      await rename(temp, this.path);
      this.previous = text;
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
}
