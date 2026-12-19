import type { Action, CommandResult, GameEnd, Snapshot } from '../../../sdk/src';
import type { MatchInterruption } from '../core/contracts';

export interface Step {
  snapshot: Snapshot;
  results: CommandResult[];
  resetEvents?: boolean;
  /** The same worker already received this match's static terrain. */
  reuseTerrain?: boolean;
}

export type Recording =
  | Step
  | {
      type: 'match_end';
      simulation?: 'goal_met' | 'goal_missed';
      matchId: string;
      results: CommandResult[];
      reason?: GameEnd['reason'];
    }
  | { type: 'match_interrupted'; matchId: string; results: CommandResult[]; reason: MatchInterruption }
  | { type: 'discarded'; matchId: string; sequence: number; reason: string }
  | { type: 'arbitration'; trace: import('./scheduler').Arbitration };
export type Request =
  | { type: 'step'; step: Step; sampleMemory?: boolean }
  | { type: 'end'; results: CommandResult[]; matchEnded?: boolean; reason?: GameEnd['reason'] };
export type Reply =
  | { type: 'error'; message: string }
  | { type: 'end' }
  | {
      type: 'decision';
      actions: Action[];
      logs: string[];
      elapsedMs: number;
      rssBytes?: number;
      timings?: import('../../../sdk/src').Timing[];
      drawings?: import('../../../sdk/src').Drawing[];
      manualPlacement?: { buildingId: string; kind: import('../../../sdk/src').Structure };
      squads?: { id: string; memberIds: string[] }[];
    };

export type Decision = Extract<Reply, { type: 'decision' }>;
