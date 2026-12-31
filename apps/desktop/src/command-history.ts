export * from '@runtime/command-history';
import type { Language } from './i18n/languages';
import type { CommandSource, CommandUpdate, CommandState, CommandDraft } from '@runtime/command-history';

export interface CommandEntry extends CommandDraft, CommandUpdate {
  id: number;
  createdAt: number;
  translations?: Partial<Record<Language, Pick<CommandDraft, 'target' | 'action' | 'details'>>>;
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
