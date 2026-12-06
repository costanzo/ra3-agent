import type { OpeningStep, StrategyProfile } from '../../core/contracts';
import { assessCombat } from './combat-evaluator';
import { baselineReinforcementGoal, planReinforcements } from './production';
import { scoutPolicy } from './scout';
import { decideSquad, selectSquad, updateSquad } from './squad';

export const openingSteps = [
  { kind: 'power_plant', name: '盟军发电厂' },
  { kind: 'barracks', name: '新兵训练营' },
  { kind: 'refinery', name: '盟军矿石精炼厂' },
] as const satisfies readonly OpeningStep[];

export const alliedBaseline: StrategyProfile = {
  id: 'allied-baseline',
  version: 1,
  create() {
    return {
      opening: openingSteps,
      production: planReinforcements,
      productionGoal: baselineReinforcementGoal,
      squad: {
        select: selectSquad,
        reinforce: updateSquad,
        decide: (world, members, retreatUntil, blocked) => decideSquad(world, members, retreatUntil, blocked, assessCombat),
      },
      scout: scoutPolicy,
      chooseAction(candidates, phase) {
        const returning = candidates.scout?.reason === 'scout_return';
        if (phase === 'retreat') {
          if (candidates.squad) return 'squad';
          if (returning) return 'scout';
          return;
        }
        if (returning) return 'scout';
        if (candidates.construction) return 'construction';
        if (candidates.reinforcement) return 'reinforcement';
        if (candidates.squad) return 'squad';
        if (candidates.scout) return 'scout';
      },
    };
  },
};
