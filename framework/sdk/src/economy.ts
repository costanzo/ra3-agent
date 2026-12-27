import type { Structure, TrainableKind } from './index';

export type Commitment = Readonly<
  { buildingId: string; cost: number } & (
    | { type: 'train'; kind: TrainableKind }
    | { type: 'build'; kind: Structure }
    | { type: 'upgrade_clearance' }
  )
>;

export const clearanceCost = 1500;

export interface Funds {
  readonly complete: boolean;
  readonly credits: number | null;
  readonly remainingQueueCost: number;
  readonly inFlight?: Commitment;
  readonly power?: Readonly<{ generated: number; consumed: number }>;
}

/** The host transfers a commitment to remainingQueueCost as soon as its queue entry is visible. */
export function budget(funds: Funds, reserved = 0) {
  const { credits, remainingQueueCost, power } = funds;
  const submitted = funds.inFlight?.cost ?? 0;
  const known =
    funds.complete &&
    credits !== null &&
    Number.isSafeInteger(credits) &&
    [submitted, remainingQueueCost, reserved].every(n => Number.isSafeInteger(n) && n >= 0);
  const available = known ? Math.max(0, credits - remainingQueueCost - submitted - reserved) : null;
  return {
    credits,
    remainingQueueCost,
    submitted,
    reserved,
    available,
    powerMargin: power && power.generated - power.consumed,
  };
}

export function canAfford(funds: Funds, cost: number, reserved = 0) {
  const { available } = budget(funds, reserved);
  return available !== null && Number.isSafeInteger(cost) && cost >= 0 && available >= cost;
}
