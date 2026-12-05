export type AgentMode = 'paused' | 'observe' | 'control';
export type AgentAction = 'move' | 'hold_ground';

export interface AgentStatus {
  mode: AgentMode;
  matchId: string | null;
  canObserve: boolean;
  canControl: boolean;
  squadSize: number;
  phase: 'waiting' | 'rally' | 'hold' | 'retreat';
  reason: 'disconnected' | 'not_in_match' | 'waiting_for_snapshot' | 'stale'
    | 'no_squad' | 'ready' | 'rally' | 'holding' | 'retreat' | 'command_unavailable';
  nextAction: AgentAction | null;
  command: { action: AgentAction; state: 'sending' | 'submitted' | 'observed' | 'unknown' | 'rejected' } | null;
}

export const agentChannels = {
  get: 'ra3:agent:get',
  changed: 'ra3:agent:changed',
  mode: 'ra3:agent:mode',
} as const;
