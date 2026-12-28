import { closeSync, openSync, writeFileSync } from 'node:fs';
import type { Recording } from './protocol';

export class Recorder {
  path?: string;
  error?: string;
  private current?: { file: number; write: (row: Recording) => void; finish: () => void };

  constructor(private readonly change: () => void) {}

  get write() {
    return this.current?.write;
  }

  start(path: string) {
    if (this.current) throw new Error('请先结束当前录制。');
    const file = openSync(path, 'wx');
    // Stopping a clip can race a decision that is still in the worker.
    let pending: Extract<Recording, { type: 'discarded' }> | undefined;
    const finish = () => {
      if (pending) writeFileSync(file, JSON.stringify(pending) + '\n');
      pending = undefined;
    };
    const write = (row: Recording) => {
      // The previous Bot may still be shutting down after a new recording starts.
      // The OS can reuse the descriptor, so compare the writer itself.
      if (this.current?.write !== write) return;
      try {
        writeFileSync(file, JSON.stringify(row) + '\n');
        pending =
          'snapshot' in row
            ? {
                type: 'discarded',
                matchId: row.snapshot.matchId,
                sequence: row.snapshot.sequence,
                reason: '录制已停止',
              }
            : undefined;
      } catch (error) {
        this.error = '录制中断 · ' + String(error);
        this.close();
      }
    };
    this.current = { file, write, finish };
    this.path = path;
    this.error = undefined;
    this.change();
    return write;
  }

  close() {
    if (!this.current) return;
    try {
      if (!this.error) this.current.finish();
    } catch (error) {
      this.error = '录制中断 · ' + String(error);
    }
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
