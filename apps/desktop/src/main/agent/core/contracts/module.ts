import type { CommandFailure, Intent } from './commands';
import type { AgentMode } from './status';
import type { Frame, WorldView } from './world';

export type ReadyFrame = Extract<Frame, { world: WorldView }>;

export interface TaskUnits {
  reserved(): ReadonlySet<string>;
  claim(unitId: string): boolean;
  release(unitId: string): void;
}

export interface FrameContext {
  readonly frame: ReadyFrame;
  readonly mode: Exclude<AgentMode, 'paused'>;
  readonly units: TaskUnits;
  /** Hold this module's place in the action order until its frame-local result is ready. */
  defer<T>(work: Promise<T>, accept: (value: T) => void, reject: (error: unknown) => void): void;
}

export interface AgentModule {
  readonly id: string;
  onStart?(matchId: string): void;
  onResume?(): void;
  canControl?(frame: ReadyFrame): boolean;
  onFrame?(context: FrameContext): void;
  candidate?(frame: ReadyFrame): Intent | undefined;
  onTakeOver?(unitId: string, world: WorldView | null): void;
  onBuildingTakeOver?(buildingId: string): void;
  onFailure?(intent: Intent, failure: CommandFailure): 'observe' | void;
  onEnd?(): void;
}

export type BuiltinTask = 'squad' | 'scout' | 'construction' | 'reinforcement';
