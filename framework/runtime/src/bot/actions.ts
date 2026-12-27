import type { Action, Snapshot, Unit } from '../../../sdk/src';
import { canSelectProtocol, protocolName } from '../../../sdk/src/protocols';
import { validTask } from '../../../sdk/src/action-manager';
import { stances, unitActionReason, validDestination } from '../../../sdk/src/unit-actions';
import { checkAttack } from '../core/attack';
import { inspectSite } from '../../../sdk/src/placement';
import { canAfford, clearanceCost } from '../../../sdk/src/economy';
import { controllableUnit, type FrameContext, type Intent, type ReadyFrame } from '../core/contracts';
import { productionInput } from '../core/production-planner';
import { validWorldPoint } from '../core/placement';
import { supportsDestination } from '../core/movement';

export function snapshotForBot(
  {
    frame,
    mode,
    units,
    inFlight,
    manualUnits,
  }: Pick<FrameContext, 'frame' | 'mode' | 'units' | 'inFlight' | 'manualUnits'>,
  blocked: ReadonlySet<string>,
  manual: ReadonlySet<string>,
): Snapshot {
  const { world, canControl, canTrain, canBuild, directAttack } = frame;
  const reserved = units.reserved();
  const available = (id: string) => !reserved.has(id) && !blocked.has('unit:' + id);
  const local: Unit[] = [];
  for (const unit of [...world.soldiers.values(), ...(world.dedicatedScouts?.values() ?? [])]) {
    if (unit.kind)
      local.push({
        ...unit,
        kind: unit.kind,
        movement: world.movements?.get(unit.id),
        available: canControl && available(unit.id),
      });
  }
  const producers = [...(world.production?.producers.values() ?? [])].map(producer => ({
    id: producer.id,
    queue: producer.queue,
    costs: Object.fromEntries(producer.options),
    available: canTrain && !manual.has(producer.id) && !blocked.has('production'),
  }));
  const yards = [...(world.construction?.yards.values() ?? [])].map(yard => ({
    id: yard.id,
    queue: yard.queue,
    costs: Object.fromEntries(yard.costs),
    ...(yard.clearance && !blocked.has('clearance') && { clearance: yard.clearance }),
    position: yard.position,
    disabled: [...(yard.disabled ?? [])],
    available: canBuild && !manual.has(yard.id) && !blocked.has('production'),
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
    manualUnits: manualUnits?.size ? [...manualUnits] : undefined,
    units: local,
    vehicles:
      world.vehicles &&
      [...world.vehicles.values()].map(vehicle => ({
        ...vehicle,
        movement: world.movements?.get(vehicle.id),
        available: canControl && available(vehicle.id) && !manualUnits?.has(vehicle.id),
      })),
    protocolPoints: world.protocolPoints,
    protocols: world.protocols,
    selectableProtocols: blocked.has('protocol') ? [] : world.selectableProtocols,
    aircraft:
      world.aircraft &&
      [...world.aircraft.values()].map(plane => ({
        ...plane,
        available: canControl && available(plane.id) && !manualUnits?.has(plane.id),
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

const names = {
  peacekeeper: '维和步兵',
  javelin: '标枪导弹兵',
  attack_dog: '警犬',
  engineer: '工程师',
  riptide: '激流 ACV',
  ifv: '多功能步兵战车',
  guardian: '守护者坦克',
  vindicator: '维和轰炸机',
  airfield: '空军基地',
  power_plant: '发电厂',
  barracks: '训练营',
  refinery: '精炼厂',
  war_factory: '装甲工厂',
};
const directions = { up: '上', down: '下', left: '左', right: '右' };

export function describe(action: Action): string {
  switch (action.type) {
    case 'upgrade_clearance':
      return action.buildingId + ' 升级二级盟军许可';
    case 'select_protocol':
      return '选择协议 ' + protocolName(action.protocolId);
    case 'move':
      return action.target
        ? action.unitId + ' 移动至 (' + action.target.x + ', ' + action.target.y + ')'
        : action.unitId + ' 向' + directions[action.direction] + '移动';
    case 'hold_ground':
      return action.unitId + ' 固守';
    case 'set_stance':
      return action.unitId + ' 切换姿态 ' + action.stance;
    case 'set_mode':
      return action.unitId + (action.alternate ? ' 切换副模式' : ' 恢复主模式');
    case 'attack':
      return action.unitId + ' 攻击 ' + action.targetId;
    case 'return_to_base':
      return action.unitId + ' 返航';
    case 'deploy':
      return action.unitId + ' 展开建造场';
    case 'train':
      return action.buildingId + ' 训练' + names[action.kind];
    case 'build':
      return action.buildingId + ' 建造' + names[action.kind];
    case 'place':
      return action.buildingId + ' 放置' + names[action.kind];
  }
}

export function validAction(action: Action): boolean {
  if (!action || typeof action !== 'object') return false;
  if (action.task !== undefined && !validTask(action.task)) return false;
  if ('unitId' in action && (typeof action.unitId !== 'string' || !action.unitId || 'buildingId' in action))
    return false;
  if (action.type !== 'select_protocol' && 'protocolId' in action) return false;
  switch (action.type) {
    case 'select_protocol':
      return (
        !('unitId' in action) &&
        !('buildingId' in action) &&
        Number.isSafeInteger(action.protocolId) &&
        action.protocolId > 0 &&
        action.protocolId <= 0xffffffff
      );
    case 'hold_ground':
    case 'return_to_base':
    case 'deploy':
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
        ['peacekeeper', 'javelin', 'attack_dog', 'engineer', 'riptide', 'ifv', 'guardian', 'vindicator'].includes(
          action.kind,
        )
      );
    case 'build':
    case 'place':
      return (
        !('unitId' in action) &&
        typeof action.buildingId === 'string' &&
        ['power_plant', 'barracks', 'refinery', 'war_factory', 'airfield'].includes(action.kind) &&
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
  if (action.type === 'select_protocol') {
    const { protocolId } = action;
    if (!canSelectProtocol(source, protocolId) || !canSelectProtocol(world, protocolId)) return;
    return { matchId, sequence, protocolId, action: { type: 'select_protocol' }, label };
  }
  if ('unitId' in action) {
    const { unitId } = action;
    if (unitActionReason(source, action)) return;
    if (action.type === 'deploy') {
      const before = source.deployment?.find(mcv => mcv.id === unitId);
      const position = world.deployment?.get(unitId);
      if (
        !position ||
        !before ||
        !validWorldPoint(position) ||
        world.source !== 'native' ||
        !world.construction?.complete ||
        world.construction.yards.size ||
        world.buildings?.some(b => b.ownership === 'local' && b.constructionYard) ||
        Math.hypot(position.x - before.position.x, position.y - before.position.y) > 10
      )
        return;
      return { matchId, sequence, unitId, reason: 'task', label, action: { type: 'deploy', position } };
    }
    const aircraft = source.aircraft?.find(item => item.id === unitId);
    if (aircraft || action.type === 'return_to_base') {
      const plane = world.aircraft?.get(unitId);
      if (!aircraft || !plane || plane.kind !== aircraft.kind || !frame.canControl || world.source !== 'native') return;
      const base = { matchId, sequence, unitId, reason: 'task' as const, label };
      if (action.type === 'return_to_base')
        return plane.canReturn ? { ...base, action: { type: 'return_to_base' } } : undefined;
      if (action.type !== 'attack' || checkAttack(frame, unitId, action)) return;
      const { type, playerId, targetId, targetType } = action;
      return { ...base, action: { type, playerId, targetId, targetType } };
    }
    const before = source.units.find(item => item.id === unitId) ?? source.vehicles?.find(item => item.id === unitId);
    const unit = controllableUnit(world, unitId);
    if (
      !frame.canControl ||
      !before ||
      !unit ||
      (unit.health?.current ?? 1) <= 0 ||
      before.kind !== unit.kind ||
      before.stance !== unit.stance
    )
      return;
    if (action.type === 'attack') {
      if (
        source.source !== world.source ||
        unit.alternateMode !== before.alternateMode ||
        checkAttack(frame, unitId, action)
      )
        return;
      return {
        matchId,
        sequence,
        unitId,
        reason: 'task',
        label,
        action: {
          type: 'attack',
          targetId: action.targetId,
          playerId: action.playerId,
          ...(action.targetType && { targetType: action.targetType }),
        },
      };
    }
    const base = { matchId, sequence, unitId, reason: 'task' as const, label };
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
    const before = source.producers.find(item => item.id === buildingId);
    const producer = production?.producers.get(buildingId);
    const cost = producer?.options.get(action.kind);
    if (
      !before?.available ||
      before.queue?.length !== 0 ||
      before.costs[action.kind] !== cost ||
      !production ||
      cost === undefined ||
      producer?.queue?.length !== 0 ||
      !canAfford(production, cost, reserve) ||
      !canAfford(source.economy, cost, reserve)
    )
      return;
    return { matchId, sequence, buildingId, label, action: { type: 'train', kind: action.kind } };
  }
  const { kind, position } = action;
  const yard = world.construction?.yards.get(buildingId);
  const cost = yard?.costs.get(kind);
  const previous = source.yards.find(item => item.id === buildingId);
  if (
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
