import type { CommandExecutor } from './command-executor';
import type { AgentManager, BuiltinTask } from './contracts';
import { FramePipeline } from './frame-pipeline';
import { AbilityManager } from './managers/ability-manager';
import { AttackManager } from './managers/attack-manager';
import { BaseManager } from './managers/base-manager';
import { BuildingManager } from './managers/building-manager';
import { BuildOrderManager } from './managers/build-order-manager';
import { CombatManager } from './managers/combat-manager';
import { EconomyManager } from './managers/economy-manager';
import { IntelManager } from './managers/intel-manager';
import { MapManager } from './managers/map-manager';
import { OpponentStrategyManager } from './managers/opponent-strategy-manager';
import { PathManager } from './managers/path-manager';
import { PlacementManager } from './managers/placement-manager';
import { ProductionManager } from './managers/production-manager';
import { ReinforcementScriptManager, type PreparedScript } from './managers/reinforcement-script-manager';
import { ScoutManager } from './managers/scout-manager';
import type { StrategyManager } from './managers/strategy-manager';
import { SquadManager } from './managers/squad-manager';
import { TargetingManager } from './managers/targeting-manager';
import { ThreatManager } from './managers/threat-manager';
import { UnitManager } from './managers/unit-manager';

const defaultTasks: readonly BuiltinTask[] = ['squad', 'scout', 'construction', 'reinforcement'];

export function createMatch(
  matchId: string,
  sequence: number,
  strategies: StrategyManager,
  commands: CommandExecutor,
  defaultScript?: () => PreparedScript | null,
  strategyId?: string,
) {
  const { strategy, policies } = strategies.startMatch(matchId, strategyId);
  const units = new UnitManager();
  const map = new MapManager();
  const intel = new IntelManager();
  const bases = new BaseManager(map, intel);
  const threats = new ThreatManager(bases);
  const opponents = new OpponentStrategyManager(threats, map);
  const buildings = new BuildingManager();
  const combat = new CombatManager(intel);
  const economy = new EconomyManager();
  const abilities = new AbilityManager();
  const path = new PathManager(map);
  const targeting = new TargetingManager(intel);
  const placement = new PlacementManager(map);
  const observations = {
    units,
    map,
    intel,
    bases,
    threats,
    opponents,
    buildings,
    combat,
    economy,
    abilities,
    path,
    targeting,
    placement,
  };
  const entries = policies.managers ?? defaultTasks;
  const opening =
    entries.includes('construction') && policies.opening
      ? new BuildOrderManager(
          policies.opening,
          () => commands.openingPending,
          placement,
          buildings,
          policies.openingPriority,
        )
      : undefined;
  const savingForOpening = () => {
    const kind = opening?.savingKind;
    return kind !== undefined && (policies.saveOpeningFunds?.(kind, observations) ?? true);
  };
  const production =
    entries.includes('reinforcement') && policies.production
      ? new ProductionManager(
          policies.production,
          new ReinforcementScriptManager(defaultScript?.() ?? null),
          () => commands.productionBusy,
          savingForOpening,
        )
      : undefined;
  const defense =
    entries.includes('squad') && policies.squad
      ? new SquadManager(policies.squad, () => !!production?.enabled)
      : undefined;
  const scout = entries.includes('scout') && policies.scout ? new ScoutManager(policies.scout) : undefined;
  const attack = policies.attackPreview ? new AttackManager(policies.attackPreview) : undefined;
  const builtins: Record<BuiltinTask, AgentManager | undefined> = {
    squad: defense,
    scout,
    construction: opening,
    reinforcement: production,
  };
  const managers = entries.flatMap(entry => {
    if (typeof entry === 'string') {
      const manager = builtins[entry];
      if (!manager && policies.managers) throw new Error('Missing policy for Agent manager: ' + entry);
      return manager ? [manager] : [];
    }
    if (Object.hasOwn(builtins, entry.id)) throw new Error('Reserved Agent manager ID: ' + entry.id);
    return entry;
  });
  if (attack) managers.push(attack);
  const pipeline = new FramePipeline(
    matchId,
    [...Object.values(observations), ...managers],
    observations,
    policies,
    () => defense?.decision?.phase ?? 'hold',
    commands,
  );
  return {
    matchId,
    lastSequence: sequence,
    strategy,
    policies,
    defense,
    scout,
    production,
    opening,
    buildings,
    opponents,
    attack,
    pipeline,
  };
}
