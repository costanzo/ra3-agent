import {
  moveModes,
  validFormation,
  validGroup,
  validRoute,
  routeSteps,
} from '../../../../framework/sdk/src/unit-actions';
import { nativeId } from '../../../../framework/sdk/src/deployment';
import { gameObject } from '../../../../framework/sdk/src/catalog';
import { terrainAt } from '../../../../framework/sdk/src/terrain';
import { readFrame } from '@runtime/adapters/bridge-adapter';
import { checkAttack } from '@runtime/core/attack';
import { abilityTargets } from '../ability-targets';
import type { AbilityTarget, Feed, MatchMap, OrderReason, UnitOrder } from '../feed';

// IPC input is untrusted. Rebuild only the fields the Bridge accepts before taking over a unit.
export function parseUnitOrder(order?: UnitOrder): UnitOrder | undefined {
  if (!order || typeof order.matchId !== 'string' || typeof order.unitId !== 'string' || !order.unitId) return;
  const { matchId, unitId, action } = order;
  if (action?.type === 'stop' || action?.type === 'scatter') return { matchId, unitId, action: { type: action.type } };
  if (action?.type === 'group') {
    if (Object.keys(action).some(key => !['type', 'members', 'order'].includes(key)) || !validGroup(unitId, action))
      return;
    const { order: inner, members } = action;
    const command =
      inner.type === 'move' ? { ...inner, target: { x: inner.target.x, y: inner.target.y } } : { ...inner };
    return { matchId, unitId, action: { type: 'group', members: [...members], order: command } };
  }
  if (action?.type === 'formation') {
    if (!validFormation(unitId, action)) return;
    const {
      members,
      angle,
      columns,
      target: { x, y },
    } = action;
    return { matchId, unitId, action: { type: 'formation', members: [...members], angle, columns, target: { x, y } } };
  }
  if (action?.type === 'route') {
    if (!validRoute(unitId, action)) return;
    return { matchId, unitId, action: { type: 'route', mode: action.mode, steps: routeSteps(action.steps) } };
  }
  if (action?.type === 'move') {
    if ('target' in action) {
      if ('direction' in action || !action.target) return;
      const { x, y } = action.target;
      if (![x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 65536)) return;
      if (action.mode !== undefined && !moveModes.includes(action.mode)) return;
      return { matchId, unitId, action: { type: 'move', target: { x, y }, ...(action.mode && { mode: action.mode }) } };
    }
    if ('mode' in action) return;
    if (['up', 'down', 'left', 'right'].includes(action.direction))
      return { matchId, unitId, action: { type: 'move', direction: action.direction } };
    return;
  }
  if (action?.type === 'attack') {
    const { playerId, targetId, targetType } = action;
    if (
      Number.isInteger(playerId) &&
      playerId >= 0 &&
      playerId <= 0xffffffff &&
      typeof targetId === 'string' &&
      targetId &&
      targetId !== unitId &&
      (targetType === 'unit' || targetType === 'building')
    )
      return { matchId, unitId, action: { type: 'attack', playerId, targetId, targetType } };
    return;
  }
  if (action?.type === 'set_stance' && ['aggressive', 'guard', 'hold_ground', 'hold_fire'].includes(action.stance))
    return { matchId, unitId, action: { type: action.type, stance: action.stance } };
  if (action?.type === 'set_mode' && typeof action.alternate === 'boolean')
    return { matchId, unitId, action: { type: action.type, alternate: action.alternate } };
  if (action?.type === 'unload') return { matchId, unitId, action: { type: 'unload' } };
  if (action?.type === 'use_ability' && typeof action.abilityId === 'string' && action.abilityId) {
    const target = parseAbilityTarget(action.target);
    if (target) return { matchId, unitId, action: { type: action.type, abilityId: action.abilityId, target } };
  }
}

function parseAbilityTarget(target?: AbilityTarget): AbilityTarget | undefined {
  if (target?.type === 'none') return { type: 'none' };
  if (target?.type === 'unit' && typeof target.targetId === 'string' && target.targetId)
    return { type: 'unit', targetId: target.targetId };
  if (target?.type === 'position') {
    const { x, y, z } = target;
    if ([x, y, z].every(value => Number.isFinite(value) && Math.abs(value) <= 65536))
      return { type: 'position', x, y, z };
  }
}

export function unitOrderFailure(
  feed: Feed,
  order: UnitOrder,
  nativeAvailable: boolean,
  map?: MatchMap,
): OrderReason | undefined {
  if (feed.connection !== 'connected' || feed.status.buildSupport !== 'supported') return 'unsupported_source';
  const native = feed.status.source === 'native';
  if (native && !nativeAvailable) return 'unsupported_source';
  if (feed.status.matchId !== order.matchId) return 'match_changed';
  if (feed.snapshot?.freshness !== 'fresh' || feed.snapshot.matchId !== order.matchId) return 'snapshot_unavailable';
  const { unitId, action } = order;
  const unit = feed.snapshot.units.find(unit =>
    native ? unit.nativeId?.toString() === unitId : unit.control?.instanceId === unitId,
  );
  if (!unit || (unit.health?.current ?? 1) <= 0) return 'unit_unavailable';
  if (action.type === 'unload') {
    if (!unit.containment) return 'not_contained';
    if (native && !unit.unloadContainerId) return 'command_unavailable';
    return;
  }
  if (unit.containment) return 'unit_contained';
  if (action.type === 'group') {
    const command = action.order;
    if (command.type === 'move' && map?.matchId !== order.matchId) return 'snapshot_unavailable';
    const destination = command.type === 'move' && map ? terrainAt(map, command.target) : undefined;
    if (destination && destination.z === undefined) return 'invalid_point';
    const frame = command.type === 'attack' ? readFrame(feed, Date.now(), nativeAvailable, map) : undefined;
    for (const id of [unitId, ...action.members]) {
      const actor = feed.snapshot.units.find(u => (native ? u.nativeId?.toString() : u.control?.instanceId) === id);
      if (!actor || !Number.isFinite(actor.health?.current) || (actor.health?.current ?? 0) <= 0)
        return 'unit_unavailable';
      if (actor.containment) return 'unit_contained';
      if (destination && !native && destination.surface !== 'land' && actor.targetKind !== 'aircraft')
        return 'invalid_point';
      if (command.type === 'set_stance' && !(native ? actor.nativeControl?.stance : actor.control?.stance))
        return 'command_rejected';
      if (command.type === 'attack') {
        if (native && !actor.nativeControl?.directAttack) return 'command_rejected';
        if (!frame?.world) return 'snapshot_unavailable';
        if (checkAttack(frame, id, command)) return 'target_unavailable';
      }
    }
    return;
  }
  if (action.type === 'route') {
    for (const step of action.steps) {
      const reason = unitOrderFailure(
        feed,
        { matchId: order.matchId, unitId: step.unitId, action: step },
        nativeAvailable,
      );
      if (reason) return reason;
    }
    return;
  }
  if (action.type === 'formation') {
    for (const member of action.members) {
      const reason = unitOrderFailure(
        feed,
        { matchId: order.matchId, unitId: member, action: { type: 'stop' } },
        nativeAvailable,
      );
      if (reason) return reason;
    }
    return;
  }
  if (
    action.type === 'move' &&
    'target' in action &&
    action.mode === 'reverse' &&
    (unit.targetKind === 'infantry' || unit.targetKind === 'aircraft')
  )
    return 'command_rejected';
  if (action.type === 'stop' || action.type === 'scatter' || action.type === 'move') return;
  if (action.type === 'attack') {
    if (native && !unit.nativeControl?.directAttack) return 'command_rejected';
    const frame = readFrame(feed, Date.now(), nativeAvailable);
    if (!frame.world) return 'snapshot_unavailable';
    if (checkAttack(frame, unitId, action)) return 'target_unavailable';
    return;
  }
  if (action.type === 'set_stance') {
    if (!(native ? unit.nativeControl?.stance : unit.control?.stance)) return 'command_rejected';
    return;
  }
  if (action.type === 'set_mode') {
    if (typeof (native ? unit.nativeControl?.mode?.alternate : unit.control?.alternate) !== 'boolean')
      return 'mode_unavailable';
    return;
  }
  if (!native) return 'unsupported_source';
  if (!nativeId(unitId) || !Number.isFinite(unit.health?.current)) return 'unit_unavailable';
  const ability = unit.nativeControl?.abilities?.find(a => a.id === action.abilityId);
  if (!ability || !gameObject(unit.typeId)?.abilities?.some(a => a.id === ability.id && a.target === ability.target))
    return 'command_rejected';
  const { target } = action;
  if (target.type === 'unit') {
    if (!nativeId(target.targetId)) return 'invalid_request';
    if (!abilityTargets(feed.snapshot, unit, ability).some(u => String(u.targetId) === target.targetId))
      return 'target_unavailable';
    return;
  }
  if (target.type !== ability.target) return 'target_unavailable';
  if (ability.id === 'tesla_nova' && unit.overWater !== true) return 'command_rejected';
  if (ability.id === 'ramming_speed' && target.type === 'position') {
    if (map?.matchId !== order.matchId || map.terrain.waterHeight == null) return 'snapshot_unavailable';
    if (terrainAt(map, target).surface !== 'water') return 'invalid_point';
  }
}
