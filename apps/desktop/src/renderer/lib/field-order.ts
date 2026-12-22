import { isConstructionYard } from '@runtime/adapters/construction-adapter';
import { MOVE_STEP } from '../../../../../framework/sdk/src/navigation';
import type { AgentStatus } from '../../agent-api';
import type { Feed, Snapshot, UnitOrder } from '../../feed';
import { unitObservationId } from '../../unit-roster';
import type { BattleGroup } from './battle-report';
import { canTakeControl } from './use-battle';

export const tasks = ['回防基地', '坚守阵地', '侵略姿态', '停止开火'] as const;
const stances = { 坚守阵地: 'hold_ground', 侵略姿态: 'aggressive', 停止开火: 'hold_fire', 警戒: 'guard' } as const;
type Action = Extract<UnitOrder['action'], { type: 'set_stance' } | { type: 'move'; target: unknown }>;
type Member = { id: string; typeId: string; handle: string | number };
export type OrderContext = { feed: Feed; agent: AgentStatus; groups: BattleGroup[] };
// Match the runtime's readFrame age limit even if a busy renderer misses feed changes.
const sampleAgeLimit = 2500;
export type FieldOrder = {
  matchId: string;
  groupId: string;
  task: string;
  description: string;
  count: number;
  action: Action;
  members: Member[];
};

// Only use a known passable cell beside a local yard. Never guess a rally point from the minimap.
function rallyPoint(snapshot: Snapshot) {
  const grid = snapshot.navigationGrid;
  const yards = snapshot.buildings?.filter(b => isConstructionYard(b.typeId) && b.health?.current !== 0);
  if (!grid || yards?.length !== 1) return;
  const { x, y } = yards[0].position;
  const cellX = Math.floor((x - grid.originX) / MOVE_STEP);
  const cellY = Math.floor((y - grid.originY) / MOVE_STEP);
  for (const [dx, dy] of [
    [2, 0],
    [0, 2],
    [-2, 0],
    [0, -2],
  ]) {
    if (grid.rows[cellY + dy]?.[cellX + dx] !== '.') continue;
    const target = {
      x: grid.originX + (cellX + dx + 0.5) * MOVE_STEP,
      y: grid.originY + (cellY + dy + 0.5) * MOVE_STEP,
    };
    if (![target.x, target.y].every(v => v >= 0 && v <= 65536)) continue;
    if (!snapshot.buildings?.some(b => Math.hypot(b.position.x - target.x, b.position.y - target.y) < 100))
      return target;
  }
}

function members(snapshot: Snapshot, group: BattleGroup, native: boolean, action: Action): Member[] {
  const ids = new Set(group.memberIds);
  const eligible: Member[] = [];
  for (const unit of snapshot.units) {
    const id = unitObservationId(unit);
    if (!id || !ids.delete(id) || unit.containment || unit.health?.current === 0) continue;
    const handle = native ? unit.nativeId : unit.control?.instanceId;
    if (!handle) continue;
    const stance = native ? unit.nativeControl?.stance : unit.control?.stance;
    if (action.type === 'set_stance' && (!stance || action.stance === stance)) continue;
    eligible.push({ id, typeId: unit.typeId, handle });
  }
  return eligible;
}

export function planOrder(feed: Feed, group: BattleGroup, task: string): FieldOrder | string {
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
  let action: Action;
  if (task === '回防基地') {
    const target = rallyPoint(snapshot);
    if (!target) return '无法确定唯一建造场附近的通行位置，请改用单位面板指定坐标。';
    action = { type: 'move', target };
  } else {
    if (!Object.hasOwn(stances, task)) return '当前不支持这条编组指令。';
    action = { type: 'set_stance', stance: stances[task as keyof typeof stances] };
  }
  const chosen = members(snapshot, group, status.source === 'native', action);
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

// Phase and membership can change between receipts. Do not enqueue a whole group at once:
// the main-process manual command gate accepts a single caller and detaches each unit from the bot.
export async function executeOrder(order: FieldOrder, read: () => OrderContext | null): Promise<string> {
  if (confirmed.has(order)) return '这条指令已处理，请勿重复下达。';
  confirmed.add(order);
  const { matchId, action } = order;
  let accepted = 0;
  const report = (message: string) => `「${order.task}」已受理 ${accepted}/${order.count} 条。${message}`;
  for (const member of order.members) {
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
    const check = accepted ? [member] : order.members;
    if (
      !live ||
      check.some(
        expected =>
          !live.some(m => m.id === expected.id && m.handle === expected.handle && m.typeId === expected.typeId),
      )
    )
      return report('编组或单位状态已变化，请重新选择。');
    if (action.type === 'move') {
      const target = rallyPoint(feed.snapshot);
      if (!target || target.x !== action.target.x || target.y !== action.target.y)
        return report('回防位置已变化，请重新选择。');
    }
    const unitId = member.handle;
    try {
      const result =
        typeof unitId === 'string'
          ? await window.ra3.orderUnit({ matchId, unitId, action })
          : await window.ra3.orderNativeUnit(
              action.type === 'move'
                ? { matchId, unitMove: { unitId, target: action.target } }
                : { matchId, unitId, action },
            );
      if (!result.ok) return report('已停止发送。未受理的单位也可能已转为手动，请核对单位状态和运行日志。');
      accepted++;
    } catch {
      return report('未收到回执，已停止发送。该单位可能已转为手动，请核对单位状态和运行日志。');
    }
  }
  return report('');
}
