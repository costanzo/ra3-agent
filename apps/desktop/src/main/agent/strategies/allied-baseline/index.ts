import type { MatchObservations, OpeningStep, StrategyProfile } from '../../core/contracts';
import { assessCombat, combatThresholds } from './combat-evaluator';
import { baselineReinforcementGoal, planReinforcements } from './production';
import { scoutPolicy } from './scout';
import { decideSquad, defendBase, selectSquad, updateSquad } from './squad';

export const openingSteps = [
  { kind: 'power_plant', name: '盟军发电厂' },
  { kind: 'barracks', name: '新兵训练营' },
  { kind: 'refinery', name: '盟军矿石精炼厂' },
] as const satisfies readonly OpeningStep[];

export const alliedBaseline = {
  id: 'allied-baseline',
  version: 1,
  create(_matchId: string) {
    return {
      opening: openingSteps,
      production: planReinforcements,
      productionGoal: baselineReinforcementGoal,
      squad: {
        targetPreviewRadius: combatThresholds.threatRadius,
        select: selectSquad,
        defend: defendBase,
        reinforce: updateSquad,
        decide: (world, members, retreatUntil, blocked, observations?: MatchObservations) => decideSquad(world, members, retreatUntil, blocked,
          observations ? soldiers => observations.combat.assess(soldiers, combatThresholds) : assessCombat, observations?.path),
      },
      scout: scoutPolicy,
      actionOrder(candidates, phase) {
        const returning = candidates.scout?.reason === 'scout_return';
        if (phase === 'retreat') return returning ? ['squad', 'scout'] : ['squad'];
        if (returning) return ['scout', 'construction', 'reinforcement', 'squad'];
        return ['construction', 'reinforcement', 'squad', 'scout'];
      },
    };
  },
} satisfies StrategyProfile;
