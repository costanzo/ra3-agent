import type { CommandExecutor } from './command-executor';
import type { AgentModule, BuiltinTask } from './contracts';
import { FramePipeline } from './frame-pipeline';
import { OpeningManager } from './managers/opening';
import { ProductionManager } from './managers/production-manager';
import { ReinforcementScript, type PreparedScript } from './managers/reinforcement-script';
import { ScoutPatrol } from './managers/scout';
import type { StrategyManager } from './managers/strategy-manager';
import { DefenseTask } from './tasks/defense';

const defaultTasks: readonly BuiltinTask[] = ['squad', 'scout', 'construction', 'reinforcement'];

export function createMatch(
  matchId: string, sequence: number, strategies: StrategyManager, commands: CommandExecutor, defaultScript?: () => PreparedScript | null,
) {
  const { strategy, policies } = strategies.startMatch(matchId);
  const entries = policies.modules ?? defaultTasks;
  const opening = entries.includes('construction') && policies.opening
    ? new OpeningManager(policies.opening, () => commands.openingPending) : undefined;
  const production = entries.includes('reinforcement') && policies.production
    ? new ProductionManager(policies.production, new ReinforcementScript(defaultScript?.() ?? null),
      () => commands.productionBusy, () => !!opening?.saving) : undefined;
  const defense = entries.includes('squad') && policies.squad
    ? new DefenseTask(policies.squad, () => !!production?.enabled) : undefined;
  const scout = entries.includes('scout') && policies.scout ? new ScoutPatrol(policies.scout) : undefined;
  const builtins: Record<BuiltinTask, AgentModule | undefined> = {
    squad: defense,
    scout,
    construction: opening,
    reinforcement: production,
  };
  const modules = entries.flatMap(entry => {
    if (typeof entry === 'string') {
      const module = builtins[entry];
      if (!module && policies.modules) throw new Error('Missing policy for Agent module: ' + entry);
      return module ? [module] : [];
    }
    if (Object.hasOwn(builtins, entry.id)) throw new Error('Reserved Agent module ID: ' + entry.id);
    return entry;
  });
  const pipeline = new FramePipeline(matchId, modules, policies, () => defense?.decision?.phase ?? 'hold', commands);
  return { matchId, lastSequence: sequence, strategy, policies, defense, scout, production, opening, pipeline };
}
