import type { Action, CommandResult, Snapshot } from '../../../sdk/src';

export interface Step {
  snapshot: Snapshot;
  results: CommandResult[];
  resetEvents?: boolean;
  /** The same worker already received this match's static terrain. */
  reuseTerrain?: boolean;
}

export type Recording = Step | { type: 'match_end'; matchId: string; results: CommandResult[] }
  | { type: 'discarded'; matchId: string; sequence: number; reason: string }
  | { type: 'arbitration'; trace: import('./scheduler').Arbitration };
export type Request = { type: 'step'; step: Step } | { type: 'end'; results: CommandResult[]; matchEnded?: boolean };
export type Reply = { type: 'error'; message: string } | { type: 'end' }
  | { type: 'decision'; actions: Action[]; logs: string[]; elapsedMs: number };

export type Decision = Extract<Reply, { type: 'decision' }>;
