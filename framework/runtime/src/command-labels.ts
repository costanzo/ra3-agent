import type { Action } from '../../sdk/src';
import { productName, gameCatalog, gameObject } from '../../sdk/src/catalog';
import { protocolName } from '../../sdk/src/protocols';
import type { CommandDraft } from './command-history';
import type {
  HudOrder,
  NativeMoveRequest,
  NativeUnitOrder,
  NativeUnitRequest,
  ProductionOrder,
  Snapshot,
  UnitOrder,
} from './feed';
import type { Intent } from './core/contracts';

export const unitActionLabels = {
  move: '移动',
  attack: '攻击',
  hold_ground: '固守',
  set_stance: '切换姿态',
  set_mode: '切换模式',
  deploy: '展开',
  deploy_core: '展开核心',
  return_to_base: '返航',
  use_ability: '使用技能',
  evacuate: '全员撤出',
} as const satisfies Record<Extract<Action, { unitId: string }>['type'], string>;

function trainLabel(name: string, count?: number) {
  return '训练' + name + (count === 5 ? ' × 5' : '');
}

type Unit = Snapshot['units'][number];
type UnitAction = UnitOrder['action'] | NativeUnitOrder['action'];
type LabelForUnit = (matchId: string, unitId: string) => string | undefined;

export const directions = {
  up: '上',
  down: '下',
  left: '左',
  right: '右',
};
const stances = { aggressive: '侵略', guard: '警戒', hold_ground: '固守', hold_fire: '停火' };
const reasons = {
  rally: '小队集结',
  holding: '小队固守',
  retreat: '小队撤退',
  scout_patrol: '近程侦察',
  scout_return: '侦察返程',
};
const number = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 2 });

function point({ x, y, z }: { x: number; y: number; z?: number }) {
  return [x, y, z]
    .flatMap(value => (typeof value === 'number' && Number.isFinite(value) ? [number.format(value)] : []))
    .join(', ');
}

function findUnit(snapshot: Snapshot | null, id: string) {
  return snapshot?.units.find(unit => unit.control?.instanceId === id || unit.nativeId?.toString() === id);
}

function move(order: NativeMoveRequest['unitMove'] | Extract<UnitAction, { type: 'move' }>) {
  if ('target' in order) return { action: '移动', details: [`目标坐标 ${point(order.target)}`] };
  return { action: directions[order.direction] ? `向${directions[order.direction]}移动` : '移动' };
}

function unitAction(action: UnitAction, unit?: Unit): Pick<CommandDraft, 'action' | 'details'> {
  switch (action?.type) {
    case 'move':
      return move(action);
    case 'attack':
      return { action: '攻击', details: [`目标编号 ${action.targetId}`] };
    case 'set_stance':
      return { action: stances[action.stance] ?? '设置姿态' };
    case 'switch_mode':
    case 'set_mode': {
      const label = unit?.nativeControl?.mode?.nextLabel ?? unit?.control?.alternateMode;
      return { action: label ? `切换至${label}` : '切换模式' };
    }
    case 'use_ability': {
      const label = unit?.nativeControl?.abilities?.find(ability => ability.id === action.abilityId)?.label;
      const { target } = action;
      const detail =
        target?.type === 'position'
          ? `目标坐标 ${point(target)}`
          : target?.type === 'unit'
            ? `目标编号 ${target.targetId}`
            : undefined;
      return { action: label ?? '使用技能', details: detail ? [detail] : undefined };
    }
    default:
      return { action: '单位操作' };
  }
}

function productionAction(
  action: ProductionOrder['action'],
  building: NonNullable<Snapshot['buildings']>[number] | undefined,
): Pick<CommandDraft, 'action' | 'details'> {
  switch (action?.type) {
    case 'upgrade_clearance':
      return { action: '升级二级盟军许可' };
    case 'train':
    case 'train_five':
    case 'build':
    case 'place': {
      const name =
        building?.trainable?.find(option => option.typeId === action.typeId)?.name ??
        building?.production?.find(item => item.typeId === action.typeId)?.name ??
        action.typeId;
      if (action.type === 'place') {
        return { action: `放置${name}`, details: action.position ? [`世界坐标 ${point(action.position)}`] : undefined };
      }
      return {
        action: action.type === 'build' ? `建造${name}` : trainLabel(name, action.type === 'train_five' ? 5 : 1),
      };
    }
    case 'pause':
    case 'resume':
    case 'cancel': {
      const name = building?.production?.find(item => item.id === action.itemId)?.name ?? '生产';
      const verb = { pause: '暂停', resume: '继续', cancel: '取消' }[action.type];
      return { action: `${verb}${name}` };
    }
    case 'sell':
      return { action: '出售' };
    case 'repair':
      return { action: action.enabled ? '开始修复' : '停止修复' };
    default:
      return { action: '建筑操作' };
  }
}

export function describeManual(
  order: ProductionOrder | HudOrder | UnitOrder | NativeUnitRequest,
  snapshot: Snapshot | null,
  labelForUnit?: LabelForUnit,
): CommandDraft {
  const { matchId } = order;
  if (snapshot?.matchId !== matchId) snapshot = null;
  const base = { matchId, source: 'manual' } as const;
  if ('buildingId' in order) {
    const building = snapshot?.buildings?.find(building => building.instanceId === order.buildingId);
    return {
      ...base,
      target: building?.name ?? '建筑',
      targetId: order.buildingId,
      ...productionAction(order.action, building),
    };
  }
  if ('unitMove' in order) {
    const targetId = String(order.unitMove.unitId);
    const unit = findUnit(snapshot, targetId);
    return {
      ...base,
      target: labelForUnit?.(matchId, targetId) ?? unit?.name ?? '单位',
      targetId,
      ...move(order.unitMove),
    };
  }
  if ('unitId' in order) {
    const targetId = String(order.unitId);
    const unit = findUnit(snapshot, targetId);
    return {
      ...base,
      target: labelForUnit?.(matchId, targetId) ?? unit?.name ?? '单位',
      targetId,
      ...unitAction(order.action, unit),
    };
  }
  const { action } = order;
  if (action?.type === 'evacuate') {
    const unit = findUnit(snapshot, action.unitId);
    return {
      ...base,
      target: labelForUnit?.(matchId, action.unitId) ?? unit?.name ?? '驻军单位',
      targetId: action.unitId,
      action: unit?.unloadContainerId ? unitActionLabels.evacuate : '撤出',
    };
  }
  if (action?.type === 'select_protocol')
    return {
      ...base,
      target: '协议',
      targetId: String(action.protocolId),
      action: '选择' + protocolName(action.protocolId),
    };
  const protocol =
    action?.type === 'activate_protocol'
      ? snapshot?.player.protocols?.find(protocol => protocol.id === action.protocolId)
      : undefined;
  return {
    ...base,
    target: '协议',
    targetId: action?.type === 'activate_protocol' ? String(action.protocolId) : undefined,
    action: protocol ? `释放${protocol.name}` : '释放协议',
  };
}

export function describeAgent(intent: Intent, snapshot: Snapshot | null, labelForUnit?: LabelForUnit): CommandDraft {
  const { matchId } = intent;
  if (snapshot?.matchId !== matchId) snapshot = null;
  const base = { matchId, source: 'agent' } as const;
  if ('protocolId' in intent)
    return {
      ...base,
      target: '协议',
      targetId: String(intent.protocolId),
      action: (intent.action.type === 'activate_protocol' ? '释放' : '选择') + protocolName(intent.protocolId),
    };
  if ('buildingId' in intent) {
    const { action } = intent;
    const building = snapshot?.buildings?.find(building => building.instanceId === intent.buildingId);
    if (action.type === 'sell' || action.type === 'repair' || 'itemId' in action)
      return {
        ...base,
        target: building?.name ?? '建筑',
        targetId: intent.buildingId,
        ...productionAction(action, building),
      };
    if (action.type === 'upgrade_clearance') {
      return {
        ...base,
        target: building?.name ?? '盟军建造场',
        targetId: intent.buildingId,
        action: '升级二级盟军许可',
        details: [intent.label ?? '装甲升级'],
      };
    }
    if (action.type === 'train') {
      return {
        ...base,
        target:
          building?.name ??
          gameCatalog.objects.find(o => o.products?.some(id => gameObject(id)?.kind === action.kind))?.name ??
          '生产建筑',
        targetId: intent.buildingId,
        action: trainLabel(productName(action.kind), action.count),
        details: [intent.label ?? '自动补员'],
      };
    }
    const details = [intent.label ?? '盟军开局'];
    if (action.type === 'place') details.push(`世界坐标 ${point(action.position)}`);
    return {
      ...base,
      target: building?.name ?? '建造场',
      targetId: intent.buildingId,
      action: `${action.type === 'build' ? '建造' : '放置'}${productName(action.kind)}`,
      details,
    };
  }
  const unit = findUnit(snapshot, intent.unitId);
  const task = intent.reason === 'task' ? intent.label : reasons[intent.reason];
  const order = intent.action;
  if (order.type === 'evacuate')
    return {
      ...base,
      target: order.containment === 'transported' ? '运输载具' : '驻军建筑',
      targetId: order.containerId,
      action: unitActionLabels.evacuate,
      details: [task, '乘员编号 ' + order.passengers.map(p => p.id).join('、')],
    };
  const action =
    order.type === 'use_ability'
      ? unitAction(
          {
            ...order,
            target:
              order.target.type === 'unit' ? { type: 'unit', targetId: Number(order.target.targetId) } : order.target,
          },
          unit,
        )
      : order.type === 'return_to_base'
        ? { action: '返航' }
        : order.type === 'deploy_core'
          ? { action: '展开' + productName(order.buildingTypeId) }
          : order.type === 'deploy'
            ? { action: '展开建造场' }
            : order.type === 'hold_ground'
              ? { action: '固守' }
              : unitAction(order, unit);
  return {
    ...base,
    target: labelForUnit?.(matchId, intent.unitId) ?? unit?.name ?? '单位',
    targetId: intent.unitId,
    action: action.action,
    details: [task, ...(action.details ?? [])],
  };
}

export function describe(action: Action): string {
  switch (action.type) {
    case 'pause':
    case 'resume':
    case 'cancel':
      return action.buildingId + ' ' + productionAction(action, undefined).action + ' ' + action.itemId;
    case 'use_ability':
      return action.unitId + ' 使用技能 ' + action.abilityId;
    case 'repair':
      return action.buildingId + (action.enabled ? ' 开始维修' : ' 停止维修');
    case 'sell':
      return action.buildingId + ' 出售';
    case 'upgrade_clearance':
      return action.buildingId + ' 升级二级盟军许可';
    case 'select_protocol':
      return '选择协议 ' + protocolName(action.protocolId);
    case 'activate_protocol':
      return '释放协议 ' + protocolName(action.protocolId);
    case 'move':
      return action.target
        ? action.unitId + ' 移动至 (' + action.target.x + ', ' + action.target.y + ')'
        : action.unitId + ' 向' + directions[action.direction] + '移动';
    case 'hold_ground':
      return action.unitId + ' 固守';
    case 'evacuate':
      return action.unitId + ' 所在载具或建筑' + unitActionLabels.evacuate;
    case 'set_stance':
      return action.unitId + ' 切换姿态 ' + action.stance;
    case 'set_mode':
      return action.unitId + (action.alternate ? ' 切换副模式' : ' 恢复主模式');
    case 'attack':
      return action.unitId + ' 攻击 ' + action.targetId;
    case 'return_to_base':
      return action.unitId + ' 返航';
    case 'deploy_core':
      return action.unitId + ' 展开核心';
    case 'deploy':
      return action.unitId + ' 展开建造场';
    case 'train':
      return action.buildingId + ' ' + trainLabel(productName(action.kind), action.count);
    case 'build':
      return action.buildingId + ' 建造' + productName(action.kind);
    case 'place':
      return action.buildingId + ' 放置' + productName(action.kind);
  }
}
