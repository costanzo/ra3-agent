import type { AgentStatus, SubmitIntent } from './core/contracts';
import type { AgentCommandObserver } from './core/command-executor';
import { StrategyManager } from './core/managers/strategy-manager';
import type { PreparedScript } from './core/managers/reinforcement-script';
import { AgentRuntime } from './core/runtime';
import { alliedBaseline } from './strategies/allied-baseline';

export function createAgent(
  submit: SubmitIntent, onChange: (status: AgentStatus) => void, now?: () => number, onCommand?: AgentCommandObserver,
  defaultScript?: () => PreparedScript | null,
): AgentRuntime {
  return new AgentRuntime(new StrategyManager([alliedBaseline], alliedBaseline.id), submit, onChange, now, onCommand, defaultScript);
}
