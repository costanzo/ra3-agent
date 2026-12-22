import { closeSync, openSync, writeFileSync } from 'node:fs';
import type { Recording } from './protocol';

export class Recorder {
  path?: string;
  error?: string;
  private current?: { file: number; write: (row: Recording) => void };

  constructor(private readonly change: () => void) {}

  get write() {
    return this.current?.write;
  }

  start(path: string) {
    if (this.current) throw new Error('请先结束当前录制。');
    const file = openSync(path, 'wx');
    const write = (row: Recording) => {
      // The previous Bot may still be shutting down after a new recording starts.
      // The OS can reuse the descriptor, so compare the writer itself.
      if (this.current?.write !== write) return;
      try {
        writeFileSync(file, JSON.stringify(row) + '\n');
      } catch (error) {
        this.error = '录制中断 · ' + String(error);
        this.close();
      }
    };
    this.current = { file, write };
    this.path = path;
    this.error = undefined;
    this.change();
    return write;
  }

  close() {
    if (!this.current) return;
    try {
      closeSync(this.current.file);
    } catch (error) {
      this.error ??= '录制关闭失败 · ' + String(error);
    }
    this.current = undefined;
    this.path = undefined;
    this.change();
  }
}
