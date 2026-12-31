import { tr } from '../../i18n';
import { isConstructionYard } from '@runtime/adapters/construction-adapter';
import { terrainAt } from '../../../../../framework/sdk/src/terrain';
import { TerrainPathfinder } from '../../../../../framework/sdk/src/terrain-pathfinder';
import type { AgentStatus } from '../../agent-api';
import type { Feed, MatchMap, Snapshot, UnitOrder } from '../../feed';
import { unitObservationId } from '../../unit-roster';
import type { BattleGroup } from './battle-report';
import { canTakeControl } from './use-battle';
import { orderErrors } from './use-snapshot-order';

export const tasks = ['defend_base', 'hold_ground', 'aggressive', 'hold_fire'] as const;
const stances = {
  hold_ground: 'hold_ground',
  aggressive: 'aggressive',
  hold_fire: 'hold_fire',
  guard: 'guard',
} as const;
const taskLabels = new Map(
  Object.entries({
    defend_base: 'common.defendBase',
    hold_ground: 'common.holdGround',
    aggressive: 'common.aggressiveStance',
    hold_fire: 'common.holdFire',
    guard: 'common.guard',
    move: 'orders.actionMove',
    attack_move: 'orders.actionAttack',
    attack: 'orders.actionTarget',
    stop: 'common.stop',
    scatter: 'common.scatter',
  } as const),
);
export function taskLabel(task: string) {
  const key = taskLabels.get(task);
  return key ? tr(key) : task;
}
export type GroupCommand = Extract<UnitOrder['action'], { type: 'group' }>['order'];
export type Member = { id: string; typeId: string; handle: string };
export type OrderContext = { feed: Feed; agent: AgentStatus; groups: BattleGroup[]; map?: MatchMap };
// Match the runtime's readFrame age limit even if a busy renderer misses feed changes.
const sampleAgeLimit = 2500;
export type FieldOrder = {
  matchId: string;
  groupId: string;
  task: string;
  description: string;
  count: number;
  action: GroupCommand;
  members: Member[];
};

// Estimate a dry approach beside the only local yard, using the same terrain as the map.
function rallyPoint(snapshot: Snapshot, map?: MatchMap) {
  if (map?.matchId !== snapshot.matchId || !snapshot.buildings) return;
  if (snapshot.buildingCount !== undefined && snapshot.buildingCount !== snapshot.buildings.length) return;
  const yards = snapshot.buildings.filter(b => isConstructionYard(b.typeId) && b.health?.current !== 0);
  if (yards.length !== 1 || terrainAt(map, yards[0].position).surface !== 'land') return;
  const yard = yards[0].position;
  const path = new TerrainPathfinder(map.terrain);
  const buildings = [
    ...snapshot.buildings,
    ...(snapshot.mapBuildings ?? []),
    ...(snapshot.allies ?? []).flatMap(ally => ally.buildings ?? []),
    ...(snapshot.enemies ?? []).flatMap(enemy => enemy.buildings?.filter(b => b.localVisibility === 'visible') ?? []),
  ];
  for (const [dx, dy] of [
    [200, 0],
    [0, 200],
    [-200, 0],
    [0, -200],
  ]) {
    const target = { x: Math.round(yard.x + dx), y: Math.round(yard.y + dy) };
    if (![target.x, target.y].every(v => v >= 0 && v <= 65536)) continue;
    if (!path.canCross(yard, target)) continue;
    if (!buildings.some(b => Math.hypot(b.position.x - target.x, b.position.y - target.y) < 120)) return target;
  }
}

export function controlMember(unit: Snapshot['units'][number], native: boolean): Member | undefined {
  const id = unitObservationId(unit);
  const handle = native ? unit.nativeId?.toString() : unit.control?.instanceId;
  if (!id || !handle || unit.containment || !Number.isFinite(unit.health?.current) || (unit.health?.current ?? 0) <= 0)
    return;
  return { id, typeId: unit.typeId, handle };
}

function members(
  snapshot: Snapshot,
  group: BattleGroup,
  native: boolean,
  action: GroupCommand,
  skipUnchanged = false,
): Member[] {
  const ids = new Set(group.memberIds);
  const eligible: Member[] = [];
  for (const unit of snapshot.units) {
    const member = controlMember(unit, native);
    if (!member || !ids.delete(member.id)) continue;
    const stance = native ? unit.nativeControl?.stance : unit.control?.stance;
    if (action.type === 'set_stance' && (!stance || (skipUnchanged && action.stance === stance))) continue;
    eligible.push(member);
  }
  return eligible;
}

export function planOrder(feed: Feed, group: BattleGroup, task: string, map?: MatchMap): FieldOrder | string {
  if (
    feed.connection !== 'connected' ||
    feed.status.gamePhase !== 'in_match' ||
    feed.status.buildSupport !== 'supported' ||
    feed.status.snapshotState !== 'fresh' ||
    feed.snapshot?.freshness !== 'fresh' ||
    feed.snapshot.matchId !== feed.status.matchId
  )
    return tr('groups.waitForAFreshSnapshot');

  const { snapshot, status } = feed;
  let action: GroupCommand;
  if (task === 'defend_base') {
    const target = rallyPoint(snapshot, map);
    if (!target) return tr('groups.cannotLocateAUniqueRallyPoint');
    action = { type: 'move', target };
  } else {
    if (!Object.hasOwn(stances, task)) return tr('groups.unsupportedGroupOrder');
    action = { type: 'set_stance', stance: stances[task as keyof typeof stances] };
  }
  const chosen = members(snapshot, group, status.source === 'native', action, true);
  const count = chosen.length;
  if (!count)
    return action.type === 'move' ? tr('groups.noMovableUnitsInThisGroup') : tr('groups.noEligibleUnitsCheckStanceAnd');
  const detail =
    action.type === 'move'
      ? tr('groups.moveNearTheConstructionYard', { x: action.target.x, y: action.target.y })
      : tr('groups.changeStanceToLabel', { task: taskLabel(task) });
  const skipped = group.count - count;
  return {
    matchId: snapshot.matchId,
    groupId: group.id,
    task,
    action,
    members: chosen,
    count,
    description: detail + (skipped > 0 ? tr('groups.skippedUnits', { skipped }) : ''),
  };
}

const confirmed = new WeakSet<FieldOrder>();

export function groupRequest(matchId: string, actors: readonly Member[], order: GroupCommand): UnitOrder {
  const [unitId, ...members] = actors.map(member => member.handle);
  return { matchId, unitId, action: members.length ? { type: 'group', members, order } : order };
}

// A type row can exceed the game's selection limit. Check the remaining members
// between batches because accepted actors have already left the bot's roster.
export async function executeOrder(order: FieldOrder, read: () => OrderContext | null): Promise<string> {
  if (confirmed.has(order)) return tr('groups.orderAlreadyHandledDoNotRepeat');
  confirmed.add(order);
  const { matchId, action } = order;
  let accepted = 0;
  const report = (message: string) =>
    tr('groups.acceptedForUnits', { task: taskLabel(order.task), accepted, count: order.count, message });
  while (accepted < order.members.length) {
    const batch = order.members.slice(accepted, accepted + 32);
    const context = read();
    const feed = context?.feed;
    if (
      feed?.connection !== 'connected' ||
      feed.snapshot?.matchId !== matchId ||
      context?.agent?.mode !== 'control' ||
      !canTakeControl(feed, context.agent) ||
      context.agent.bot?.error ||
      feed.status.snapshotState !== 'fresh' ||
      !(Date.now() - Date.parse(feed.snapshot.capturedAt) < sampleAgeLimit)
    )
      return report(tr('groups.controlOrSnapshotChangedSendingStopped'));
    const group = context.groups.find(g => g.id === order.groupId);
    const live = group && members(feed.snapshot, group, feed.status.source === 'native', action);
    // On confirmation validate the entire proposal. After a handoff the bot removes that unit from its squad.
    const check = accepted ? batch : order.members;
    if (
      !live ||
      check.some(
        expected =>
          !live.some(m => m.id === expected.id && m.handle === expected.handle && m.typeId === expected.typeId),
      )
    )
      return report(tr('groups.groupOrUnitStatusChangedSelect'));
    if (
      action.type === 'move' &&
      (context.map?.matchId !== matchId || terrainAt(context.map, action.target).z === undefined)
    )
      return report(tr('groups.mapOrTargetChangedSelectAgain'));
    if (order.task === 'defend_base' && action.type === 'move') {
      const target = rallyPoint(feed.snapshot, context.map);
      if (!target || target.x !== action.target.x || target.y !== action.target.y)
        return report(tr('groups.rallyPointChangedSelectAgain'));
    }
    try {
      const result = await window.ra3.orderUnit(groupRequest(matchId, batch, action));
      if (!result.ok) return report(orderErrors[result.reason] + tr('groups.unconfirmedUnitsMayBeUnderManual'));
      accepted += batch.length;
    } catch {
      return report(tr('groups.noReceiptSendingStoppedCheckUnit'));
    }
  }
  return report('');
}
