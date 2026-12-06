import type { ReinforcementGoalV1 } from '../../../../strategy-script';
import type { ProductionPlanner } from '../../core/contracts';
import { planReinforcementGoal } from '../../core/production-planner';

export const baselineReinforcementGoal: ReinforcementGoalV1 = {
  targets: { peacekeeper: 3, javelin: 3 },
  reserveCredits: 500,
};

export const planReinforcements: ProductionPlanner = (world, excluded) =>
  planReinforcementGoal(world, excluded, baselineReinforcementGoal);
