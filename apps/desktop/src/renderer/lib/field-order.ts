import { isConstructionYard } from '@runtime/adapters/construction-adapter';
import { terrainAt } from '../../../../../framework/sdk/src/terrain';
import { TerrainPathfinder } from '../../../../../framework/sdk/src/terrain-pathfinder';
import type { AgentStatus } from '../../agent-api';
import type { Feed, MatchMap, Snapshot, UnitOrder } from '../../feed';
import { unitObservationId } from '../../unit-roster';
import type { BattleGroup } from './battle-report';
import { canTakeControl } from './use-battle';
import { orderErrors } from './use-snapshot-order';

export const tasks = ['回防基地', '坚守阵地', '侵略姿态', '停止开火'] as const;
const stances = { 坚守阵地: 'hold_ground', 侵略姿态: 'aggressive', 停止开火: 'hold_fire', 警戒: 'guard' } as const;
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
    return '请等待当前对局的最新快照。';

  const { snapshot, status } = feed;
  let action: GroupCommand;
  if (task === '回防基地') {
    const target = rallyPoint(snapshot, map);
    if (!target) return '无法确定唯一建造场附近的陆地落点，请改用单位面板指定坐标。';
    action = { type: 'move', target };
  } else {
    if (!Object.hasOwn(stances, task)) return '当前不支持这条编组指令。';
    action = { type: 'set_stance', stance: stances[task as keyof typeof stances] };
  }
  const chosen = members(snapshot, group, status.source === 'native', action, true);
  const count = chosen.length;
  if (!count) return action.type === 'move' ? '该组没有可移动的单位。' : '没有可切换的单位，请检查当前姿态或驻防状态。';
  const detail =
    action.type === 'move' ? `移动到建造场附近（${action.target.x}, ${action.target.y}）` : `切换战斗姿态为「${task}」`;
  const skipped = group.count - count;
  return {
    matchId: snapshot.matchId,
    groupId: group.id,
    task,
    action,
    members: chosen,
    count,
    description: detail + (skipped > 0 ? `，跳过 ${skipped} 个单位` : ''),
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
  if (confirmed.has(order)) return '这条指令已处理，请勿重复下达。';
  confirmed.add(order);
  const { matchId, action } = order;
  let accepted = 0;
  const report = (message: string) => `「${order.task}」已受理 ${accepted}/${order.count} 个单位。${message}`;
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
      return report('指挥权限或快照已变化，已停止发送。');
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
      return report('编组或单位状态已变化，请重新选择。');
    if (
      action.type === 'move' &&
      (context.map?.matchId !== matchId || terrainAt(context.map, action.target).z === undefined)
    )
      return report('本局地图或目标点已变化，请重新选择。');
    if (order.task === '回防基地' && action.type === 'move') {
      const target = rallyPoint(feed.snapshot, context.map);
      if (!target || target.x !== action.target.x || target.y !== action.target.y)
        return report('回防位置已变化，请重新选择。');
    }
    try {
      const result = await window.ra3.orderUnit(groupRequest(matchId, batch, action));
      if (!result.ok) return report(orderErrors[result.reason] + '未受理的单位也可能已转为手动，请核对运行日志。');
      accepted += batch.length;
    } catch {
      return report('未收到回执，已停止发送。该单位可能已转为手动，请核对单位状态和运行日志。');
    }
  }
  return report('');
}
