import type { AgentStatus, SubmitIntent } from './core/contracts';
import { StrategyManager } from './core/managers/strategy-manager';
import { AgentRuntime } from './core/runtime';
import { alliedBaseline } from './strategies/allied-baseline';

export function createAgent(submit: SubmitIntent, onChange: (status: AgentStatus) => void, now?: () => number): AgentRuntime {
  return new AgentRuntime(new StrategyManager([alliedBaseline], alliedBaseline.id), submit, onChange, now);
}
