import { directions } from '../command-labels';
export { describe } from '../command-labels';
import type { Action, Snapshot } from '../../../sdk/src';
import { isTrainableKind, isStructure } from '../../../sdk/src/catalog';
import { abilityReason, maintenanceReason, validAbility } from '../../../sdk/src/capabilities';
import { protocolAllowed } from '../core/protocols';
import { validTask } from '../../../sdk/src/action-manager';
import { stances, unitActionReason, validDestination } from '../../../sdk/src/unit-actions';
import { currentDeployment } from '../core/deployment';
import { checkAttack } from '../core/attack';
import { evacuationIds, sameEvacuation } from '../core/evacuation';
import { currentQueueTarget } from '../core/production-queue';
import { availableQueueTarget, validItemId } from '../../../sdk/src/production-queue';
import { inspectSite } from '../../../sdk/src/placement';
import { canAfford, clearanceCost, trainingCost, validTrainingCount } from '../../../sdk/src/economy';
import { controllableUnit, type Intent, type ReadyFrame, type WorldView } from '../core/contracts';
import { validWorldPoint } from '../core/placement';

function productionInput(world: WorldView): Snapshot['economy'] {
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

function supportsDestination(world: WorldView) {
  return world.source === 'native' ? !!world.terrain : world.source === 'demo' && !!world.navigationGrid;
}

export interface SnapshotContext {
  frame: ReadyFrame;
  mode: Snapshot['mode'];
  inFlight?: Snapshot['economy']['inFlight'];
  manualUnits?: ReadonlySet<string>;
  manualBuildings?: ReadonlySet<string>;
  blockedTargets?: ReadonlySet<string>;
}

const empty: ReadonlySet<string> = new Set();

export function snapshotForBot({
  frame,
  mode,
  inFlight,
  manualUnits = empty,
  manualBuildings = empty,
  blockedTargets: blocked = empty,
}: SnapshotContext): Snapshot {
  const { world, canControl, canTrain, canBuild, directAttack } = frame;
  const available = (id: string) => !manualUnits.has(id) && !blocked.has('unit:' + id);
  const local = [...world.soldiers.values()].map(unit => ({
    ...unit,
    movement: world.movements?.get(unit.id),
    available: canControl && available(unit.id),
  }));
  const producers = [...(world.production?.producers.values() ?? [])].map(producer => ({
    id: producer.id,
    queue: producer.queue,
    costs: Object.fromEntries(producer.options),
    ...(producer.disabled?.size && { disabledReasons: Object.fromEntries(producer.disabled) }),
    available: canTrain && !manualBuildings.has(producer.id) && !blocked.has('production'),
  }));
  const yards = [...(world.construction?.yards.values() ?? [])].map(yard => ({
    id: yard.id,
    queue: yard.queue,
    costs: Object.fromEntries(yard.costs),
    ...(yard.clearance && !blocked.has('clearance') && { clearance: yard.clearance }),
    position: yard.position,
    disabled: [...(yard.disabled ?? [])],
    ...(yard.disabledReasons?.size && { disabledReasons: Object.fromEntries(yard.disabledReasons) }),
    available: canBuild && !manualBuildings.has(yard.id) && !blocked.has('production'),
  }));
  return {
    matchId: world.matchId,
    sequence: world.sequence,
    capturedAt: world.capturedAt,
    mode,
    roster: world.roster,
    source: world.source,
    capabilities: {
      canControl,
      canTrain,
      canBuild,
      directAttack,
      directBuildingAttack: frame.directBuildingAttack,
      moveTo: supportsDestination(world),
    },
    deployment:
      world.deployment && [...world.deployment].map(([id, position]) => ({ id, position, available: available(id) })),
    manualUnits: manualUnits.size ? [...manualUnits] : undefined,
    evacuations: world.evacuations?.map(group => ({
      ...group,
      available:
        !manualBuildings.has(group.containerId) &&
        !blocked.has('evacuation:' + group.containerId) &&
        evacuationIds(group).every(available),
    })),
    units: local,
    actors:
      world.actors &&
      [...world.actors.values()].map(a => ({
        ...a,
        movement: world.movements?.get(a.id),
        available: canControl && available(a.id),
      })),
    maintenance:
      world.maintenance &&
      [...world.maintenance.values()].map(b => ({
        ...b,
        available: !manualBuildings.has(b.id) && !blocked.has('production'),
      })),
    vehicles:
      world.vehicles &&
      [...world.vehicles.values()].map(vehicle => ({
        ...vehicle,
        movement: world.movements?.get(vehicle.id),
        available: canControl && available(vehicle.id),
      })),
    protocolPoints: world.protocolPoints,
    protocols: world.protocols,
    selectableProtocols: blocked.has('protocol') ? [] : world.selectableProtocols,
    activatableProtocols: blocked.has('protocol') ? [] : world.activatableProtocols,
    aircraft:
      world.aircraft &&
      [...world.aircraft.values()].map(plane => ({
        ...plane,
        available: canControl && available(plane.id),
      })),
    observedUnits: world.observedUnits ?? [],
    enemies: world.visibleEnemies,
    buildings: world.buildings ?? [],
    producers,
    yards,
    structures: world.construction?.owned ?? [],
    constructionComplete: world.construction?.complete,
    navigationGrid: world.navigationGrid,
    terrain: world.terrain,
    economy: { ...productionInput(world), power: world.power, inFlight },
  };
}

export function validAction(action: Action): boolean {
  if (!action || typeof action !== 'object') return false;
  if (action.task !== undefined && !validTask(action.task)) return false;
  if ('unitId' in action && (typeof action.unitId !== 'string' || !action.unitId || 'buildingId' in action))
    return false;
  if (action.type !== 'select_protocol' && action.type !== 'activate_protocol' && 'protocolId' in action) return false;
  if (action.type !== 'train' && 'count' in action) return false;
  if ('itemId' in action && action.type !== 'pause' && action.type !== 'resume' && action.type !== 'cancel')
    return false;
  switch (action.type) {
    case 'pause':
    case 'resume':
    case 'cancel':
      return (
        !('unitId' in action) &&
        !('kind' in action) &&
        !('typeId' in action) &&
        typeof action.buildingId === 'string' &&
        !!action.buildingId &&
        validItemId(action.itemId)
      );
    case 'select_protocol':
    case 'activate_protocol':
      return (
        Object.keys(action).every(key => key === 'type' || key === 'protocolId' || key === 'task') &&
        Number.isSafeInteger(action.protocolId) &&
        action.protocolId > 0 &&
        action.protocolId <= 0xffffffff
      );
    case 'use_ability':
      return 'unitId' in action && validAbility(action);
    case 'repair':
    case 'sell':
      return (
        !('unitId' in action) &&
        typeof action.buildingId === 'string' &&
        !!action.buildingId &&
        (action.type === 'sell' || typeof action.enabled === 'boolean')
      );
    case 'deploy_core':
    case 'deploy':
      return (
        'unitId' in action && Object.keys(action).every(key => key === 'unitId' || key === 'type' || key === 'task')
      );
    case 'hold_ground':
    case 'evacuate':
    case 'return_to_base':
      return 'unitId' in action;
    case 'move':
      if ('target' in action) {
        return (
          'unitId' in action &&
          !('direction' in action) &&
          !!action.target &&
          Number.isFinite(action.target.x) &&
          Number.isFinite(action.target.y)
        );
      }
      return 'unitId' in action && typeof action.direction === 'string' && Object.hasOwn(directions, action.direction);
    case 'set_stance':
      return 'unitId' in action && stances.includes(action.stance);
    case 'set_mode':
      return 'unitId' in action && typeof action.alternate === 'boolean';
    case 'attack':
      return (
        'unitId' in action &&
        typeof action.targetId === 'string' &&
        (action.targetType === undefined || action.targetType === 'unit' || action.targetType === 'building') &&
        !!action.targetId &&
        Number.isSafeInteger(action.playerId) &&
        action.playerId >= 0 &&
        action.playerId <= 0xffffffff
      );
    case 'upgrade_clearance':
      return (
        !('unitId' in action) && typeof action.buildingId === 'string' && !!action.buildingId && !('kind' in action)
      );
    case 'train':
      return (
        !('unitId' in action) &&
        typeof action.buildingId === 'string' &&
        !!action.buildingId &&
        validTrainingCount(action.count) &&
        isTrainableKind(action.kind)
      );
    case 'build':
    case 'place':
      return (
        !('unitId' in action) &&
        typeof action.buildingId === 'string' &&
        !!action.buildingId &&
        isStructure(action.kind) &&
        (action.autoSite === undefined || typeof action.autoSite === 'boolean') &&
        !!action.position &&
        validWorldPoint(action.position)
      );
    default:
      return false;
  }
}

/** Recheck the actor and its relevant state before binding a slow decision to the latest frame. */
export function toIntent(action: Action, source: Snapshot, frame: ReadyFrame, label: string): Intent | undefined {
  const { world } = frame;
  const { matchId, sequence } = world;
  if (matchId !== source.matchId || world.capturedAt - source.capturedAt > 1000) return;
  if (action.type === 'select_protocol' || action.type === 'activate_protocol') {
    const { type, protocolId } = action;
    if (type === 'activate_protocol' && source.roster?.self.id !== world.roster?.self.id) return;
    if (!validAction(action) || !protocolAllowed(source, type, protocolId) || !protocolAllowed(world, type, protocolId))
      return;
    return { matchId, sequence, protocolId, action: { type }, label };
  }
  if ('unitId' in action) {
    const { unitId } = action;
    if (unitActionReason(source, action)) return;
    const base = { matchId, sequence, unitId, reason: 'task' as const, label };
    if (action.type === 'evacuate') {
      const before = source.evacuations?.find(group => group.passengers.some(p => p.id === unitId));
      const group = before && sameEvacuation(world, unitId, before);
      if (!group) return;
      return { ...base, action: { type: 'evacuate', ...group } };
    }
    const original = source.actors?.find(u => u.id === unitId);
    const current = world.actors?.get(unitId);
    if (original && (current?.typeId !== original.typeId || world.source !== 'native')) return;
    if (action.type === 'deploy' || action.type === 'deploy_core') {
      if (!validAction(action) || !frame.canControl || source.roster?.self.id !== world.roster?.self.id) return;
      const before = action.type === 'deploy' ? source.deployment?.find(mcv => mcv.id === unitId) : original;
      const deployment = currentDeployment(world, unitId, action.type);
      if (
        !before ||
        !deployment ||
        !(Math.hypot(deployment.position.x - before.position.x, deployment.position.y - before.position.y) <= 10)
      )
        return;
      return { ...base, action: deployment };
    }
    if (action.type === 'use_ability') {
      if (
        !original ||
        !frame.canControl ||
        abilityReason(current, action, world.visibleEnemies, world.roster, world.observedUnits)
      )
        return;
      return {
        ...base,
        action: { type: 'use_ability', abilityId: action.abilityId, target: action.target },
      };
    }
    const aircraft = source.aircraft?.find(item => item.id === unitId);
    if ((aircraft && action.type === 'attack') || action.type === 'return_to_base') {
      const plane = world.aircraft?.get(unitId);
      if (!aircraft || !plane || plane.kind !== aircraft.kind || !frame.canControl || world.source !== 'native') return;
      if (action.type === 'return_to_base')
        return plane.canReturn ? { ...base, action: { type: 'return_to_base' } } : undefined;
      if (action.type !== 'attack' || checkAttack(frame, unitId, action)) return;
      const { type, playerId, targetId, targetType } = action;
      return { ...base, action: { type, playerId, targetId, targetType } };
    }
    const before =
      source.units.find(item => item.id === unitId) ?? source.vehicles?.find(item => item.id === unitId) ?? original;
    const unit = controllableUnit(world, unitId);
    if (
      !frame.canControl ||
      !before ||
      !unit ||
      (unit.health?.current ?? 1) <= 0 ||
      ('kind' in before && before.kind !== unit.kind) ||
      before.stance !== unit.stance
    )
      return;
    if (action.type === 'attack') {
      if (
        source.source !== world.source ||
        unit.alternateMode !== before.alternateMode ||
        unit.weaponMode !== before.weaponMode ||
        checkAttack(frame, unitId, action)
      )
        return;
      return {
        ...base,
        action: {
          type: 'attack',
          targetId: action.targetId,
          playerId: action.playerId,
          ...(action.targetType && { targetType: action.targetType }),
        },
      };
    }
    if (action.type === 'set_mode') {
      if (world.source !== 'native' || unit.alternateMode !== before.alternateMode) return;
      return { ...base, action: { type: 'set_mode', alternate: action.alternate } };
    }
    if (action.type === 'move') {
      if (action.target) {
        if (!validDestination(world, action.target)) return;
        const { x, y } = action.target;
        return { ...base, action: { type: 'move', target: { x, y } } };
      }
      if (Math.hypot(before.position.x - unit.position.x, before.position.y - unit.position.y) > 10) return;
      return { ...base, action: { type: 'move', direction: action.direction } };
    }
    if (action.type === 'set_stance') return { ...base, action: { type: 'set_stance', stance: action.stance } };
    return { ...base, action: { type: 'hold_ground' } };
  }
  const { buildingId } = action;
  if ('itemId' in action) {
    const before = availableQueueTarget(source, buildingId, action);
    if (!before || !frame.canTrain || world.roster?.self.id !== source.roster?.self.id) return;
    const { type, itemId } = action;
    const order = { type, itemId, typeId: before.typeId, state: before.state };
    if (!currentQueueTarget(world, buildingId, order)) return;
    return { matchId, sequence, buildingId, label, action: order };
  }
  if (action.type === 'repair' || action.type === 'sell') {
    const before = source.maintenance?.find(b => b.id === buildingId);
    const current = world.maintenance?.get(buildingId);
    if (
      source.source !== 'native' ||
      world.source !== 'native' ||
      !before?.available ||
      before.typeId !== current?.typeId ||
      maintenanceReason(before, action) ||
      maintenanceReason(current, action)
    )
      return;
    return {
      matchId,
      sequence,
      buildingId,
      label,
      action: action.type === 'sell' ? { type: 'sell' } : { type: 'repair', enabled: action.enabled },
    };
  }
  const production = world.production;
  const reserve = action.task?.reserveCredits ?? 0;
  if (action.type === 'upgrade_clearance') {
    const before = source.yards.find(y => y.id === buildingId);
    const yard = world.construction?.yards.get(buildingId);
    if (
      !source.capabilities.canBuild ||
      !frame.canBuild ||
      source.source !== 'native' ||
      world.source !== 'native' ||
      !source.constructionComplete ||
      !world.construction?.complete ||
      !before?.available ||
      before.clearance !== 'available' ||
      before.queue.length ||
      yard?.clearance !== 'available' ||
      yard.queue.length ||
      !production ||
      !canAfford(source.economy, clearanceCost, reserve) ||
      !canAfford(production, clearanceCost, reserve)
    )
      return;
    return { matchId, sequence, buildingId, label, action: { type: 'upgrade_clearance' } };
  }
  if (action.type === 'train') {
    const { kind, count } = action;
    const before = source.producers.find(item => item.id === buildingId);
    const producer = production?.producers.get(buildingId);
    const unitCost = producer?.options.get(kind);
    const cost = trainingCost(unitCost, count);
    if (
      source.source !== world.source ||
      !source.capabilities.canTrain ||
      !frame.canTrain ||
      !before?.available ||
      before.queue?.length !== 0 ||
      before.costs[kind] !== unitCost ||
      before.disabledReasons?.[kind] !== undefined ||
      !production ||
      cost === undefined ||
      producer?.queue?.length !== 0 ||
      producer.disabled?.has(kind) ||
      !canAfford(production, cost, reserve) ||
      !canAfford(source.economy, cost, reserve)
    )
      return;
    return {
      matchId,
      sequence,
      buildingId,
      label,
      ...(reserve > 0 && { reserveCredits: reserve }),
      action: { type: 'train', kind, ...(count !== undefined && { count }) },
    };
  }
  const { kind, position } = action;
  const yard = world.construction?.yards.get(buildingId);
  const cost = yard?.costs.get(kind);
  const previous = source.yards.find(item => item.id === buildingId);
  if (
    !source.capabilities.canBuild ||
    !frame.canBuild ||
    !world.construction?.complete ||
    source.constructionComplete !== true ||
    !previous?.available ||
    previous.costs[kind] !== cost ||
    !yard ||
    cost === undefined ||
    [...source.structures, ...world.construction.owned].some(
      item => Math.hypot(item.position.x - position.x, item.position.y - position.y) <= 75,
    ) ||
    world.buildings?.some(item => Math.hypot(item.position.x - position.x, item.position.y - position.y) <= 1)
  )
    return;
  if (
    action.autoSite &&
    (!previous.position ||
      inspectSite(source, previous.position, kind, position) ||
      inspectSite(
        {
          terrain: world.terrain,
          navigationGrid: world.navigationGrid,
          buildings: world.buildings ?? [],
          structures: world.construction.owned,
          enemies: world.visibleEnemies,
        },
        yard.position,
        kind,
        position,
      ))
  )
    return;
  if (action.type === 'place') {
    if (
      !previous.queue.some(item => item.kind === kind && item.ready) ||
      !yard.queue.some(item => item.kind === kind && item.ready)
    )
      return;
    return { matchId, sequence, buildingId, label, action: { type: 'place', kind, position } };
  }
  if (
    previous.queue.length !== 0 ||
    previous.disabled?.includes(kind) ||
    yard.queue.length ||
    yard.disabled?.has(kind) ||
    !production ||
    !canAfford(production, cost, reserve) ||
    !canAfford(source.economy, cost, reserve)
  )
    return;
  return { matchId, sequence, buildingId, label, action: { type: 'build', kind } };
}
