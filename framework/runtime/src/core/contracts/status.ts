import type { Frame } from './world';

export type AgentMode = 'paused' | 'observe' | 'control';

export interface BotStatus {
  trace?: import('../../bot/scheduler').Arbitration;
  feedback?: readonly import('../../../../sdk/src').CommandResult[];
  name: string;
  elapsedMs?: number;
  sequence?: number;
  actions: string[];
  skipped: string[];
  logs: string[];
  error?: string;
}

export interface AgentStatus {
  bot?: BotStatus;
  mode: AgentMode;
  matchId: string | null;
  canObserve: boolean;
  canControl: boolean;
  reason: Extract<Frame, { world: null }>['reason'] | 'ready' | 'running';
}
