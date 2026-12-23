export type { AgentMode, AgentStatus } from '@runtime/core/contracts';

export const agentChannels = {
  get: 'ra3:agent:get',
  changed: 'ra3:agent:changed',
  mode: 'ra3:agent:mode',
} as const;
