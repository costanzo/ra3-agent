import type { AbilityTarget, Action, Contact, Location, Snapshot, Stance } from './index';
import { maintenanceReason } from './capabilities';
import { deployCore } from './deployment';
import { evacuate } from './evacuation';
import { gameObject, isStructure, isTrainableKind } from './catalog';
import { canAfford, clearanceCost, trainingCost, type TrainingCount } from './economy';
import { availableQueueTarget, type QueueOrder } from './production-queue';
import { findProductionOption, productionReason, type ProductionOption } from './technology';
import { unitActionReason, type UnitAction } from './unit-actions';

type Target = Contact & { readonly constructionYard?: boolean; readonly ownership?: string };

export function unitOrders(frame: Snapshot, id: string | undefined, passengerId?: string) {
  const check = <T extends UnitAction>(action: T) => (!id || unitActionReason(frame, action) ? undefined : action);
  const attack = (target: Target) => {
    if (!id || !target.id || target.playerId === undefined || (target.ownership && target.ownership !== 'enemy'))
      return;
    return check({
      type: 'attack',
      unitId: id,
      playerId: target.playerId,
      targetId: target.id,
      ...('constructionYard' in target && { targetType: 'building' as const }),
    });
  };
  return {
    canAttack: (target: Target) => !!attack(target),
    attack,
    deployCore: () => (id ? deployCore(frame, id) : undefined),
    deploy: () => (id ? check({ type: 'deploy', unitId: id }) : undefined),
    /** The entire transport or garrison is unloaded. */
    evacuate: () => (passengerId ? evacuate(frame, passengerId) : undefined),
    setStance: (stance: Stance) => (id ? check({ type: 'set_stance', unitId: id, stance }) : undefined),
    setMode: (alternate: boolean) => (id ? check({ type: 'set_mode', unitId: id, alternate }) : undefined),
    useAbility: (abilityId: string, target: AbilityTarget = { type: 'none' }) =>
      id ? check({ type: 'use_ability', unitId: id, abilityId, target }) : undefined,
  };
}

export function buildingOrders(frame: Snapshot, id: string | undefined, options?: readonly ProductionOption[]) {
  const productionOption = (type: string) => findProductionOption(options, type);
  const enabled = (type: string, structure: boolean) => {
    if (options === undefined) return true;
    const option = productionOption(type);
    return !!option && !!option.structure === structure && !productionReason(option);
  };
  const producer = id ? frame.producers.find(p => p.id === id) : undefined;
  const yard = id ? frame.yards.find(y => y.id === id) : undefined;
  const maintenance = id ? frame.maintenance?.find(b => b.id === id) : undefined;
  const controlQueue = (type: QueueOrder['type'], itemId: string) => {
    if (id && availableQueueTarget(frame, id, { type, itemId })) return { type, buildingId: id, itemId };
  };
  const train = (type: string, count?: TrainingCount): Extract<Action, { type: 'train' }> | undefined => {
    const kind = gameObject(type)?.kind;
    if (
      !id ||
      !isTrainableKind(kind) ||
      !frame.capabilities.canTrain ||
      !producer?.available ||
      !enabled(type, false) ||
      producer.disabledReasons?.[kind] !== undefined ||
      producer.queue?.length !== 0
    )
      return;
    const cost = trainingCost(producer.costs[kind], count);
    if (cost !== undefined && canAfford(frame.economy, cost))
      return { type: 'train', kind, buildingId: id, ...(count !== undefined && { count }) };
  };
  const construct = (type: string, position: Location): Extract<Action, { type: 'build' | 'place' }> | undefined => {
    const kind = gameObject(type)?.kind;
    if (!position || ![position.x, position.y, position.z].every(n => Number.isFinite(n) && Math.abs(n) <= 65536))
      return;
    if (!id || !isStructure(kind) || !frame.capabilities.canBuild || !frame.constructionComplete || !yard?.available)
      return;
    const cost = yard.costs[kind];
    if (cost === undefined) return;
    if (yard.queue.some(q => q.kind === kind && q.ready)) return { type: 'place', buildingId: id, kind, position };
    if (
      yard.queue.length === 0 &&
      !yard.disabled?.includes(kind) &&
      enabled(type, true) &&
      canAfford(frame.economy, cost)
    )
      return { type: 'build', buildingId: id, kind, position };
  };
  return {
    producer,
    yard,
    maintenance,
    productionOption,
    upgradeClearance: (): Extract<Action, { type: 'upgrade_clearance' }> | undefined =>
      id &&
      frame.source === 'native' &&
      frame.capabilities.canBuild &&
      frame.constructionComplete &&
      yard?.available &&
      yard.clearance === 'available' &&
      !yard.queue.length &&
      canAfford(frame.economy, clearanceCost)
        ? { type: 'upgrade_clearance', buildingId: id }
        : undefined,
    canTrain: (type: string, count?: TrainingCount) => !!train(type, count),
    pauseProduction: (itemId: string) => controlQueue('pause', itemId),
    resumeProduction: (itemId: string) => controlQueue('resume', itemId),
    cancelProduction: (itemId: string) => controlQueue('cancel', itemId),
    train,
    construct,
    canConstruct: (type: string, position: Location) => !!construct(type, position),
    repair: (enabled = true): Action | undefined =>
      id &&
      maintenance?.available &&
      frame.source === 'native' &&
      !maintenanceReason(maintenance, { type: 'repair', enabled })
        ? { type: 'repair', buildingId: id, enabled }
        : undefined,
    sell: (): Action | undefined =>
      id && maintenance?.available && frame.source === 'native' && !maintenanceReason(maintenance, { type: 'sell' })
        ? { type: 'sell', buildingId: id }
        : undefined,
  };
}

// Keep action factories out of serialized observations and structuredClone.
export function withOrders<T extends object, O extends object>(object: T, orders: O): Readonly<T & O> {
  for (const [key, value] of Object.entries(orders)) Object.defineProperty(object, key, { value, enumerable: false });
  return Object.freeze(object) as Readonly<T & O>;
}
