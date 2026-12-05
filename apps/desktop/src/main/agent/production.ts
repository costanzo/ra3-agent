import type { TrainIntent } from './commands';
import type { InfantryKind, WorldView } from './world';

const TARGET: Readonly<Record<InfantryKind, number>> = { peacekeeper: 3, javelin: 3 };
const TRAINING_ORDER: readonly InfantryKind[] = ['peacekeeper', 'javelin'];
const CASH_RESERVE = 500;

export type ReinforcementPlan =
  | { state: 'ready'; intent: TrainIntent }
  | { state: 'target_met' | 'insufficient_funds' | 'waiting_for_queue' | 'no_producer' | 'data_unavailable' };

export type ProductionPlanner = (world: WorldView, excluded: ReadonlySet<string>) => ReinforcementPlan;

export const planReinforcements: ProductionPlanner = (world, excluded) => {
  const production = world.production;
  if (!production?.complete || production.credits === null) return { state: 'data_unavailable' };
  const producers = [...production.producers.values()];
  if (producers.some(producer => producer.queue === null)) return { state: 'data_unavailable' };

  const total = { ...production.infantry };
  for (const producer of producers) {
    for (const kind of producer.queue ?? []) {
      if (kind) ++total[kind];
    }
  }
  const deficits = TRAINING_ORDER.filter(kind => total[kind] < TARGET[kind]);
  if (!deficits.length) return { state: 'target_met' };

  const budget = production.credits - production.remainingQueueCost - CASH_RESERVE;
  let unavailableFunds = false;
  let busyProducers = false;
  for (const kind of deficits) {
    for (const producer of producers) {
      const cost = producer.options.get(kind);
      if (excluded.has(producer.id) || cost === undefined) continue;
      if (producer.queue?.length) {
        busyProducers = true;
      } else if (cost > budget) {
        unavailableFunds = true;
      } else {
        return {
          state: 'ready',
          intent: { matchId: world.matchId, sequence: world.sequence, buildingId: producer.id, action: { type: 'train', kind } },
        };
      }
    }
  }
  if (unavailableFunds) return { state: 'insufficient_funds' };
  return { state: busyProducers ? 'waiting_for_queue' : 'no_producer' };
};
