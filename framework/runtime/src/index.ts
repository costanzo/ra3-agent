import type { AgentStatus, StrategyProfile, SubmitIntent } from './core/contracts';
import type { AgentCommandObserver } from './core/command-executor';
import { StrategyManager } from './core/managers/strategy-manager';
import { AgentRuntime } from './core/runtime';
import { alliedBaseline } from './strategies/allied-baseline';
import { alliedAssault } from './strategies/allied-assault';
import { alliedSentry } from './strategies/allied-sentry';

export const agentProfiles: readonly StrategyProfile[] = [alliedBaseline, alliedSentry, alliedAssault];

export function configureAgent(profiles = agentProfiles, selectedId: string = alliedBaseline.id) {
  const strategies = new StrategyManager(profiles, selectedId);
  return (
    submit: SubmitIntent,
    onChange: (status: AgentStatus) => void,
    now?: () => number,
    onCommand?: AgentCommandObserver,
  ) => new AgentRuntime(strategies, submit, onChange, now, onCommand, alliedAssault.id);
}

export const createAgent = configureAgent();
