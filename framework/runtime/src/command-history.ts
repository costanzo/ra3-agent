export const commandStates = [
  'queued',
  'sending',
  'submitted',
  'confirmed',
  'not_sent',
  'rejected',
  'unknown',
] as const;

export type CommandState = (typeof commandStates)[number];
export type CommandSource = 'manual' | 'agent';

export interface CommandUpdate {
  state: CommandState;
  reason?: string;
}

export interface CommandDraft {
  matchId: string;
  source: CommandSource;
  target: string;
  targetId?: string;
  action: string;
  details?: readonly string[];
}
