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
      reason: GameEnd['reason'];
    }
  | { type: 'match_interrupted'; matchId: string; results: CommandResult[]; reason: MatchInterruption }
  | { type: 'discarded'; matchId: string; sequence: number; reason: string }
  | { type: 'arbitration'; trace: import('./scheduler').Arbitration };

export function isBoundary(row: Recording, matchId: string | undefined) {
  if (!matchId || !('type' in row)) return false;
  if (row.type === 'match_end')
    return row.matchId === matchId && (row.reason === 'left_match' || row.reason === 'match_changed');
  return (
    row.type === 'match_interrupted' &&
    row.matchId === matchId &&
    (row.reason === 'waiting_for_game' || row.reason === 'unknown' || row.reason === 'missing_match_id')
  );
}

export type Request =
  | { type: 'step'; step: Step; sampleMemory?: boolean }
  | { type: 'end'; results: CommandResult[]; reason?: GameEnd['reason'] };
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
