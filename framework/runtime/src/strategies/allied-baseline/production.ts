import { budget } from '../../../../sdk/src/economy';
import type { InfantryKind, ProductionPlanner } from '../../core/contracts';
import { planUnitTraining, productionInput } from '../../core/production-planner';

const trainingOrder: readonly InfantryKind[] = ['peacekeeper', 'javelin'];
const targets = { peacekeeper: 3, javelin: 3 };
const reserveCredits = 500;

export const planReinforcements: ProductionPlanner = (world, excluded) => {
  const input = productionInput(world);
  const { available } = budget(input, reserveCredits);
  if (available === null) return { state: 'data_unavailable' };
  const deficits = trainingOrder.filter(kind => input.owned[kind] + input.queued[kind] < targets[kind]);
  if (!deficits.length) return { state: 'target_met' };
  return planUnitTraining(world, excluded, deficits, available);
};
