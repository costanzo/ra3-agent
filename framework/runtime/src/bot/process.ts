import { fork, type ChildProcess } from 'node:child_process';
import { join, resolve } from 'node:path';
import { replayCatalogArgs } from './catalog-archive';
import type { CommandResult } from '../../../sdk/src';
import type { Decision, Reply, Step } from './protocol';

/** One worker per match. The parent owns deadlines, validation and all Bridge requests. */
export class BotProcess {
  catalogHash?: string;
  private child?: ChildProcess;
  private pending?: { resolve(value: Decision): void; reject(error: Error): void; timer: NodeJS.Timeout };
  private closed = false;
  private failure?: Error;
  private exited?: Promise<void>;
  private acknowledged = false;

  constructor(
    private readonly entry: string,
    private readonly timeoutMs = 1000,
    private readonly cwd?: string,
    private readonly onCleanup?: (done: Promise<void>) => void,
  ) {}

  private start() {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' } as NodeJS.ProcessEnv;
    for (const key of Object.keys(env)) if (/^RA3_ADVISOR_KEY_/i.test(key)) delete env[key];
    const child = fork(join(__dirname, 'bot-worker.cjs'), [resolve(this.entry), ...replayCatalogArgs()], {
      cwd: this.cwd,
      execArgv: [],
      env,
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    this.exited = new Promise(resolve => child.once('close', () => resolve()));
    child.on('error', error => this.fail(error));
    child.on('exit', code => {
      if (!this.acknowledged) this.fail(new Error('Bot 进程已退出，退出码 ' + code));
    });
    child.on('message', (reply: Reply) => {
      if (reply?.type === 'end' && this.closed) {
        this.acknowledged = true;
        return child.kill();
      }
      if (reply?.type === 'error') return this.fail(new Error(reply.message));
      if (
        !this.pending ||
        reply?.type !== 'decision' ||
        !Array.isArray(reply.actions) ||
        reply.actions.length > 128 ||
        !Array.isArray(reply.logs) ||
        !reply.logs.every(item => typeof item === 'string') ||
        !Number.isFinite(reply.elapsedMs)
      ) {
        return this.fail(new Error('Bot 返回了无效的决策'));
      }
      clearTimeout(this.pending.timer);
      this.catalogHash ??= reply.botCatalogHash;
      this.pending.resolve(reply);
      this.pending = undefined;
    });
    const killOnExit = () => child.kill();
    process.once('exit', killOnExit);
    child.once('close', () => process.removeListener('exit', killOnExit));
    this.child = child;
    return child;
  }

  step(input: Step, sampleMemory = false): Promise<Decision> {
    return new Promise((resolve, reject) => {
      if (this.failure) return reject(this.failure);
      if (this.closed || this.pending) return reject(new Error('Bot 当前不可用'));
      const startup = !this.child;
      const child = this.child ?? this.start();
      const timer = setTimeout(
        () => this.fail(new Error('Bot 决策超时')),
        startup ? this.timeoutMs + 2000 : this.timeoutMs,
      );
      this.pending = { resolve, reject, timer };
      child.send({ type: 'step', step: input, sampleMemory }, error => {
        if (error) this.fail(error);
      });
    });
  }

  private fail(error: Error) {
    this.failure ??= error;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(error);
      this.pending = undefined;
    }
    this.child?.kill('SIGKILL');
  }

  // A boundary is complete only after cleanup is acknowledged and the worker exits.
  async waitForEnd() {
    await this.exited;
    if (this.failure) throw this.failure;
    if (!this.acknowledged) throw new Error('Bot 未确认清理');
  }

  end(results: CommandResult[] = [], reason?: import('../../../sdk/src').GameEnd['reason']) {
    const child = this.child;
    if (this.closed) return;
    this.closed = true;
    if (!child) return;
    this.onCleanup?.(this.waitForEnd());
    if (!child.connected) {
      if (child.exitCode === null && !child.signalCode) this.fail(new Error('Bot 清理前已断开'));
      return;
    }
    child.send({ type: 'end', results, reason }, error => {
      if (error) this.fail(error);
    });
    const timer = setTimeout(() => {
      if (!this.acknowledged) this.fail(new Error('Bot 清理超时'));
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    }, 500);
    timer.unref();
    child.once('exit', () => clearTimeout(timer));
  }
}
