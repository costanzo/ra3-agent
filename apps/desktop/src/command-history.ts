export * from '@runtime/command-history';
import type { CommandSource, CommandUpdate, CommandState } from '@runtime/command-history';

export interface CommandDraft {
  matchId: string;
  source: CommandSource;
  target: string;
  targetId?: string;
  action: string;
  details?: readonly string[];
}

export interface CommandEntry extends CommandDraft, CommandUpdate {
  id: number;
  createdAt: number;
}

export interface CommandHistoryQuery {
  matchId?: string;
  beforeId?: number;
  source?: CommandSource;
  state?: CommandState;
}

export interface CommandHistoryPage {
  matchId: string | null;
  active: boolean;
  revision: number;
  entries: CommandEntry[];
  nextBeforeId: number | null;
}

export type CommandHistoryChange =
  | (Pick<CommandHistoryPage, 'matchId' | 'active' | 'revision'> & { type: 'match' })
  | { type: 'entry'; revision: number; entry: CommandEntry };

export const commandHistoryChannels = {
  get: 'ra3:commands:get',
  changed: 'ra3:commands:changed',
} as const;
