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
  clicksSent?: number;
}
