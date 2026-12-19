export type {
  AgentMode,
  AgentStatus,
  OpeningStatus,
  ReinforcementStatus,
  ScoutingStatus,
} from '@runtime/core/contracts';

export const agentChannels = {
  get: 'ra3:agent:get',
  changed: 'ra3:agent:changed',
  mode: 'ra3:agent:mode',
  assault: 'ra3:agent:assault',
  reinforcement: 'ra3:agent:reinforcement',
  scouting: 'ra3:agent:scouting',
  opening: 'ra3:agent:opening',
} as const;
