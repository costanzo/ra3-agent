import { measure } from './debug';
import type { Action, Behavior, CommandResult, Snapshot } from './index';
import { budget } from './economy';

export interface Task {
  readonly id: string;
  readonly source: string;
  /** Opt into bounded re-proposal after a transient attack or recall rejection. */
  readonly retryOnRejection?: boolean;
  readonly priority: number;
  /** Exclusive deadline in the same clock as Snapshot.capturedAt. */
  readonly expiresAt: number;
  /** Minimum balance after paying for this proposal, including other tasks' reservations. */
  readonly reserveCredits: number;
}

export interface TaskOptions {
  readonly source?: string;
  readonly retryOnRejection?: boolean;
  readonly priority?: number;
  readonly ttlMs?: number;
  readonly reserveCredits?: number;
}

interface Entry {
  behavior: Behavior;
  options: TaskOptions;
}

export function validTask(task: Task) {
  const name = (value: string) => typeof value === 'string' && value.length <= 100 && value.trim().length > 0;
  return (
    !!task &&
    name(task.id) &&
    name(task.source) &&
    (task.retryOnRejection === undefined || typeof task.retryOnRejection === 'boolean') &&
    Number.isInteger(task.priority) &&
    task.priority >= 0 &&
    task.priority <= 100 &&
    Number.isSafeInteger(task.expiresAt) &&
    Number.isSafeInteger(task.reserveCredits) &&
    task.reserveCredits >= 0
  );
}

export function propose(snapshot: Snapshot, id: string, action: Action, options: TaskOptions = {}): Action {
  const ttl = options.ttlMs ?? 1000;
  const task = {
    id,
    source: options.source ?? id,
    ...(options.retryOnRejection !== undefined && { retryOnRejection: options.retryOnRejection }),
    priority: options.priority ?? 50,
    expiresAt: snapshot.capturedAt + ttl,
    reserveCredits: options.reserveCredits ?? 0,
  };
  if (!validTask(task) || !Number.isInteger(ttl) || ttl <= 0 || ttl > 1000) throw new Error('无效的任务参数 ' + id);
  return { ...action, task };
}

/** Collect fresh proposals only. Scheduling and final authorization belong to the host. */
export class ActionManager implements Behavior {
  readonly id = 'action';
  private readonly entries = new Map<string, Entry>();
  private readonly reservations = new Map<string, number>();

  add(id: string, behavior: Behavior, options: TaskOptions = {}) {
    if (!id.trim() || this.entries.has(id)) throw new Error('任务 ID 为空或重复 ' + id);
    this.entries.set(id, { behavior, options: { ...options } });
    return this;
  }

  reserve(id: string, credits: number) {
    if (!this.entries.has(id) || !Number.isSafeInteger(credits) || credits < 0) throw new Error('无效的资金预留 ' + id);
    this.reservations.set(id, credits);
    return this;
  }

  budget(snapshot: Snapshot, id: string) {
    const entry = this.entries.get(id);
    if (!entry) throw new Error('未注册的任务 ' + id);
    let reserved = entry.options.reserveCredits ?? 0;
    for (const [owner, amount] of this.reservations) if (owner !== id) reserved += amount;
    return budget(snapshot.economy, reserved);
  }

  cancel(id: string) {
    this.reservations.delete(id);
    return this.entries.delete(id);
  }

  async onStep(snapshot: Snapshot): Promise<Action[]> {
    const proposals: { id: string; entry: Entry; action: Action }[] = [];
    for (const [id, entry] of [...this.entries]) {
      if (this.entries.get(id) !== entry) continue;
      const output = await measure(snapshot, id, () => entry.behavior.onStep(snapshot));
      if (output) for (const action of 'type' in output ? [output] : output) proposals.push({ id, entry, action });
    }
    const total = [...this.reservations.values()].reduce((sum, cost) => sum + cost, 0);
    return proposals
      .filter(({ id, entry }) => this.entries.get(id) === entry)
      .map(({ id, entry, action }) =>
        propose(snapshot, id, action, {
          ...entry.options,
          reserveCredits:
            total -
            (this.reservations.get(id) ?? 0) +
            Math.max(entry.options.reserveCredits ?? 0, action.task?.reserveCredits ?? 0),
        }),
      );
  }

  async onCommandResult(result: CommandResult) {
    const id = result.action.task?.id;
    if (id) await this.entries.get(id)?.behavior.onCommandResult?.(result);
  }

  onEnd() {
    this.entries.clear();
    this.reservations.clear();
  }
}
