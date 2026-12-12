import type { Action, CommandResult, Snapshot } from '../../../sdk/src';

export interface Step {
  snapshot: Snapshot;
  results: CommandResult[];
}

export type Request = { type: 'step'; step: Step } | { type: 'end'; results: CommandResult[] };
export type Reply = { type: 'error'; message: string } | { type: 'end' }
  | { type: 'decision'; actions: Action[]; logs: string[]; elapsedMs: number };

export type Decision = Extract<Reply, { type: 'decision' }>;
