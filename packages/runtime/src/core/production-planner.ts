import { budget } from '../../../sdk/src/economy';
import type { ProductionInputV1, ReinforcementGoalV1 } from '../strategy-script';
import type { InfantryKind, ProductionPlanner, ReinforcementPlan, TrainableUnitKind, WorldView } from './contracts';

const trainingOrder: readonly InfantryKind[] = ['peacekeeper', 'javelin'];

export function productionInput(world: WorldView): ProductionInputV1 {
  const production = world.production;
  const owned = production?.infantry ?? { peacekeeper: 0, javelin: 0 };
  const queued = { peacekeeper: 0, javelin: 0 };
  let complete = production?.complete ?? false;
  for (const producer of production?.producers.values() ?? []) {
    if (producer.queue === null) complete = false;
    for (const kind of producer.queue ?? []) {
      if (kind === 'peacekeeper' || kind === 'javelin') ++queued[kind];
    }
  }
  return {
    credits: production?.credits ?? null,
    complete,
    owned,
    queued,
    remainingQueueCost: production?.remainingQueueCost ?? 0,
  };
}

export function planReinforcementGoal(
  world: WorldView,
  excluded: Parameters<ProductionPlanner>[1],
  goal: ReinforcementGoalV1 | null,
): ReinforcementPlan {
  const input = productionInput(world);
  const { owned, queued } = input;
  const { available } = budget(input, goal?.reserveCredits);
  if (!world.production || available === null) return { state: 'data_unavailable' };
  if (!goal) return { state: 'script_waiting' };
  const deficits = trainingOrder.filter(kind => owned[kind] + queued[kind] < goal.targets[kind]);
  if (!deficits.length) return { state: 'target_met' };
  return planUnitTraining(world, excluded, deficits, available);
}

export function planUnitTraining<Kind extends TrainableUnitKind>(
  world: WorldView,
  excluded: ReadonlySet<string>,
  deficits: readonly Kind[],
  budget: number,
): ReinforcementPlan<Kind> {
  let unavailableFunds = false;
  let busyProducers = false;
  for (const kind of deficits) {
    for (const producer of world.production?.producers.values() ?? []) {
      const cost = producer.options.get(kind);
      if (excluded.has(producer.id) || cost === undefined) continue;
      if (!producer.queue || producer.queue.length) {
        busyProducers = true;
      } else if (cost > budget) {
        unavailableFunds = true;
      } else {
        return {
          state: 'ready',
          intent: {
            matchId: world.matchId,
            sequence: world.sequence,
            buildingId: producer.id,
            action: { type: 'train', kind },
          },
        };
      }
    }
  }
  if (unavailableFunds) return { state: 'insufficient_funds' };
  return { state: busyProducers ? 'waiting_for_queue' : 'no_producer' };
}
