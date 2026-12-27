import { protocolName } from '../../../../framework/sdk/src/protocols';
import type { CommandDraft } from '../command-history';
import type {
  HudOrder,
  NativeMoveRequest,
  NativeUnitOrder,
  NativeUnitRequest,
  ProductionOrder,
  Snapshot,
  UnitOrder,
} from '../feed';
import type { Intent } from '@runtime/core/contracts';

type Unit = Snapshot['units'][number];
type UnitAction = UnitOrder['action'] | NativeUnitOrder['action'];
type LabelForUnit = (matchId: string, unitId: string) => string | undefined;

const directions = {
  up: '上',
  down: '下',
  left: '左',
  right: '右',
};
const stances = { aggressive: '侵略', guard: '警戒', hold_ground: '固守', hold_fire: '停火' };
const products = {
  peacekeeper: '维和步兵',
  javelin: '标枪导弹兵',
  attack_dog: '警犬',
  engineer: '盟军工程师',
  riptide: '激流 ACV',
  ifv: '多功能步兵战车',
  guardian: '守护者坦克',
  war_factory: '装甲工厂',
  airfield: '空军基地',
  vindicator: '维和轰炸机',
  power_plant: '盟军发电厂',
  barracks: '新兵训练营',
  refinery: '盟军矿石精炼厂',
};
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
        action: action.type === 'build' ? `建造${name}` : `训练${name}${action.type === 'train_five' ? ' × 5' : ''}`,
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
      action: '撤出',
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
      action: '选择' + protocolName(intent.protocolId),
    };
  if ('buildingId' in intent) {
    const { action } = intent;
    const building = snapshot?.buildings?.find(building => building.instanceId === intent.buildingId);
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
          (action.kind === 'vindicator'
            ? '空军基地'
            : ['guardian', 'ifv', 'riptide'].includes(action.kind)
              ? '装甲工厂'
              : '新兵训练营'),
        targetId: intent.buildingId,
        action: `训练${products[action.kind]}`,
        details: [intent.label ?? '自动补员'],
      };
    }
    const details = [intent.label ?? '盟军开局'];
    if (action.type === 'place') details.push(`世界坐标 ${point(action.position)}`);
    return {
      ...base,
      target: building?.name ?? '建造场',
      targetId: intent.buildingId,
      action: `${action.type === 'build' ? '建造' : '放置'}${products[action.kind]}`,
      details,
    };
  }
  const unit = findUnit(snapshot, intent.unitId);
  const task = intent.reason === 'task' ? intent.label : reasons[intent.reason];
  const order = intent.action;
  const action =
    order.type === 'return_to_base'
      ? { action: '返航' }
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
