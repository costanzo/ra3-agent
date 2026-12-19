import { Worker } from 'node:worker_threads';
import type { ScriptJobs } from './worker';

interface PendingJob {
  timer: ReturnType<typeof setTimeout>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

type Reply = { id: number } & ({ ok: true; value: unknown } | { ok: false; reason: string });

export class ScriptWorker {
  private worker?: Worker;
  private readonly pending = new Map<number, PendingJob>();
  private nextId = 0;

  constructor(private readonly path: string) {}

  warm(): void {
    if (this.worker) return;
    const worker = new Worker(this.path, { resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 } });
    this.worker = worker;
    worker.on('message', (reply: Reply) => {
      if (this.worker !== worker) return;
      const job = this.pending.get(reply.id);
      if (!job) return;
      this.pending.delete(reply.id);
      clearTimeout(job.timer);
      if (reply.ok) job.resolve(reply.value);
      else job.reject(new Error(reply.reason));
    });
    worker.on('error', () => this.stop(worker, '脚本工作进程出错'));
    worker.on('exit', () => this.stop(worker, '脚本工作进程已退出'));
  }

  run<K extends keyof ScriptJobs>(
    kind: K,
    payload: ScriptJobs[K]['input'],
    timeout: number,
  ): Promise<ScriptJobs[K]['output']> {
    return new Promise((resolve, reject) => {
      if (this.pending.size >= 8) return reject(new Error('脚本工作进程正忙'));
      this.warm();
      const worker = this.worker!;
      const id = ++this.nextId;
      const timer = setTimeout(() => this.stop(worker, '脚本评估超时'), timeout);
      this.pending.set(id, { timer, resolve: value => resolve(value as ScriptJobs[K]['output']), reject });
      try {
        worker.postMessage({ id, job: { kind, payload } });
      } catch {
        this.stop(worker, '无法向脚本工作进程提交请求');
      }
    });
  }

  close(): void {
    if (this.worker) this.stop(this.worker, '应用正在退出');
  }

  private stop(worker: Worker, reason: string): void {
    if (this.worker !== worker) return;
    this.worker = undefined;
    void worker.terminate().catch(() => {});
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this.pending.clear();
  }
}
