import type { Action } from '../../sdk/src';
import { productName, gameCatalog, gameObject } from '../../sdk/src/catalog';
import { protocolName } from '../../sdk/src/protocols';
import type { CommandDraft } from './command-history';
import type { BuildingOrder, Order, Snapshot, UnitOrder } from './feed';
import type { Intent } from './core/contracts';

const chineseTerms = {
  move: '移动',
  waypoints: '路径点',
  stop: '停止',
  scatter: '散开',
  formation: '队形移动',
  group: '编组指令',
  attack: '攻击',
  stance: '切换姿态',
  mode: '切换模式',
  deploy: '展开',
  deployCore: '展开核心',
  returnBase: '返航',
  useAbility: '使用技能',
  evacuate: '全员撤出',
  train: '训练',
  patrol: '循环巡逻',
  plan: '协同计划',
  attackMove: '行进攻击',
  assault: '突击移动',
  force: '强制移动',
  reverse: '倒退移动',
  up: '上',
  down: '下',
  left: '左',
  right: '右',
  aggressive: '侵略',
  guard: '警戒',
  holdGround: '固守',
  holdFire: '停火',
  groupPrefix: '编组',
  members: ' 个单位 · 其他成员 ',
  separator: '、',
  units: ' 人 · ',
  columns: ' 列 · ',
  setStance: '设置姿态',
  unload: '撤出',
  unitAction: '单位操作',
  rally: '设置集结点',
  upgrade: '升级二级盟军许可',
  production: '生产',
  pause: '暂停',
  resume: '继续',
  cancel: '取消',
  sell: '出售',
  repair: '开始修复',
  stopRepair: '停止修复',
  buildingAction: '建筑操作',
  building: '建筑',
  unit: '单位',
  protocol: '协议',
  select: '选择',
  activate: '释放',
  activateProtocol: '释放协议',
  alliedYard: '盟军建造场',
  factory: '生产建筑',
  yard: '建造场',
  transport: '运输载具',
  garrison: '驻军建筑',
  passengers: '乘员编号 ',
  deployYard: '展开建造场',
  startRepair: '开始维修',
  endRepair: '停止维修',
  selectProtocol: '选择协议',
  to: '至 (',
  steps: ' 步',
  groupOf: ' · 编组 ',
  unitCount: ' 个单位',
  plus: ' 等 ',
  formationTo: ' 个单位队形移动至 (',
  container: ' 所在载具或建筑',
  alternate: '切换副模式',
  normal: '恢复主模式',
  build: '建造',
  place: '放置',
  position: '目标坐标 ',
  target: '目标编号 ',
  world: '世界坐标 ',
  switchTo: '切换至',
  direction: (name: string) => '向' + name + '移动',
};
export type CommandTerms = typeof chineseTerms;

// Format a command while the source snapshot is still available. No UI state is
// shared by the runtime, bot worker, or desktop.
export function createCommandLabels(
  terms: CommandTerms = chineseTerms,
  gameName: (name: string) => string = name => name,
  locale = 'zh-CN',
) {
  const localizedProduct = (kind: Parameters<typeof productName>[0]) => gameName(productName(kind));
  const localizedProtocol = (id: Parameters<typeof protocolName>[0]) => gameName(protocolName(id));
  function factoryName(kind: string) {
    const factory = gameCatalog.objects.find(o => o.products?.some(id => gameObject(id)?.kind === kind));
    return factory && gameName(factory.name);
  }

  const unitActionLabels = {
    move: terms.move,
    route: terms.waypoints,
    stop: terms.stop,
    scatter: terms.scatter,
    formation: terms.formation,
    group: terms.group,
    attack: terms.attack,
    set_stance: terms.stance,
    set_mode: terms.mode,
    deploy: terms.deploy,
    deploy_core: terms.deployCore,
    return_to_base: terms.returnBase,
    use_ability: terms.useAbility,
    evacuate: terms.evacuate,
  } as const satisfies Record<Extract<Action, { unitId: string }>['type'], string>;

  function trainLabel(name: string, count?: number) {
    return terms.train + name + (count === 5 ? ' × 5' : '');
  }

  type Unit = Snapshot['units'][number];
  type UnitAction = UnitOrder['action'];
  type LabelForUnit = (matchId: string, unitId: string) => string | undefined;

  const routeLabels = { waypoints: terms.waypoints, patrol: terms.patrol, plan: terms.plan } as const;
  const moveLabels = {
    attack: terms.attackMove,
    assault: terms.assault,
    force: terms.force,
    reverse: terms.reverse,
  } as const;
  const directions = {
    up: terms.up,
    down: terms.down,
    left: terms.left,
    right: terms.right,
  };
  const stances = {
    aggressive: terms.aggressive,
    guard: terms.guard,
    hold_ground: terms.holdGround,
    hold_fire: terms.holdFire,
  };
  const number = new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 2 });

  function point({ x, y, z }: { x: number; y: number; z?: number }) {
    return [x, y, z]
      .flatMap(value => (typeof value === 'number' && Number.isFinite(value) ? [number.format(value)] : []))
      .join(', ');
  }

  function findUnit(snapshot: Snapshot | null, id: string) {
    return snapshot?.units.find(unit => unit.control?.instanceId === id || unit.nativeId?.toString() === id);
  }

  function move(order: Extract<UnitAction, { type: 'move' }>) {
    if ('target' in order)
      return {
        action: order.mode ? moveLabels[order.mode] : terms.move,
        details: [terms.position + point(order.target)],
      };
    return { action: directions[order.direction] ? terms.direction(directions[order.direction]) : terms.move };
  }

  function unitAction(action: UnitAction, unit?: Unit): Pick<CommandDraft, 'action' | 'details'> {
    switch (action?.type) {
      case 'move':
        return move(action);
      case 'stop':
      case 'scatter':
        return { action: unitActionLabels[action.type] };
      case 'route':
        return {
          action: routeLabels[action.mode],
          details: action.steps.map(
            step =>
              step.unitId +
              ' ' +
              (step.type === 'move'
                ? (step.mode ? moveLabels[step.mode] : terms.move) + ' ' + point(step.target)
                : terms.attack + ' ' + step.targetId),
          ),
        };
      case 'group': {
        const inner = unitAction(action.order, unit);
        return {
          action: terms.groupPrefix + inner.action,
          details: [
            action.members.length + 1 + terms.members + action.members.join(terms.separator),
            ...(inner.details ?? []),
          ],
        };
      }
      case 'formation':
        return {
          action: terms.formation,
          details: [action.members.length + 1 + terms.units + action.columns + terms.columns + point(action.target)],
        };
      case 'attack':
        return { action: terms.attack, details: [terms.target + action.targetId] };
      case 'set_stance':
        return { action: stances[action.stance] ?? terms.setStance };
      case 'unload':
        return { action: unit?.unloadContainerId ? unitActionLabels.evacuate : terms.unload };
      case 'set_mode': {
        const label = unit?.nativeControl?.mode?.nextLabel ?? unit?.control?.alternateMode;
        return { action: label ? terms.switchTo + gameName(label) : terms.mode };
      }
      case 'use_ability': {
        const label = unit?.nativeControl?.abilities?.find(ability => ability.id === action.abilityId)?.label;
        const { target } = action;
        const detail =
          target?.type === 'position'
            ? terms.position + point(target)
            : target?.type === 'unit'
              ? terms.target + target.targetId
              : undefined;
        return { action: label ? gameName(label) : terms.useAbility, details: detail ? [detail] : undefined };
      }
      default:
        return { action: terms.unitAction };
    }
  }

  function productionAction(
    action: BuildingOrder['action'],
    building: NonNullable<Snapshot['buildings']>[number] | undefined,
  ): Pick<CommandDraft, 'action' | 'details'> {
    switch (action?.type) {
      case 'rally':
        return { action: terms.rally, details: [point(action.target)] };
      case 'upgrade_clearance':
        return { action: terms.upgrade };
      case 'train':
      case 'build':
      case 'place': {
        const name = gameName(
          building?.trainable?.find(option => option.typeId === action.typeId)?.name ??
            building?.production?.find(item => item.typeId === action.typeId)?.name ??
            action.typeId,
        );
        if (action.type === 'place') {
          return {
            action: terms.place + name,
            details: action.position ? [terms.world + point(action.position)] : undefined,
          };
        }
        return {
          action: action.type === 'build' ? terms.build + name : trainLabel(name, action.count),
        };
      }
      case 'pause':
      case 'resume':
      case 'cancel': {
        const name = gameName(building?.production?.find(item => item.id === action.itemId)?.name ?? terms.production);
        const verb = { pause: terms.pause, resume: terms.resume, cancel: terms.cancel }[action.type];
        return { action: `${verb}${name}` };
      }
      case 'sell':
        return { action: terms.sell };
      case 'repair':
        return { action: action.enabled ? terms.repair : terms.stopRepair };
      default:
        return { action: terms.buildingAction };
    }
  }

  function describeManual(order: Order, snapshot: Snapshot | null, labelForUnit?: LabelForUnit): CommandDraft {
    const { matchId } = order;
    if (snapshot?.matchId !== matchId) snapshot = null;
    const base = { matchId, source: 'manual' } as const;
    if ('buildingId' in order) {
      const building = snapshot?.buildings?.find(building => building.instanceId === order.buildingId);
      return {
        ...base,
        target: (building && gameName(building.name)) ?? terms.building,
        targetId: order.buildingId,
        ...productionAction(order.action, building),
      };
    }
    if ('unitId' in order) {
      const targetId = order.unitId;
      const unit = findUnit(snapshot, targetId);
      return {
        ...base,
        target: labelForUnit?.(matchId, targetId) ?? (unit && gameName(unit.name)) ?? terms.unit,
        targetId,
        ...unitAction(order.action, unit),
      };
    }
    const { action } = order;
    if (action?.type === 'select_protocol')
      return {
        ...base,
        target: terms.protocol,
        targetId: String(action.protocolId),
        action: terms.select + localizedProtocol(action.protocolId),
      };
    const protocol =
      action?.type === 'activate_protocol'
        ? snapshot?.player.protocols?.find(protocol => protocol.id === action.protocolId)
        : undefined;
    return {
      ...base,
      target: terms.protocol,
      targetId: action?.type === 'activate_protocol' ? String(action.protocolId) : undefined,
      action: protocol ? terms.activate + gameName(protocol.name) : terms.activateProtocol,
    };
  }

  function describeAgent(intent: Intent, snapshot: Snapshot | null, labelForUnit?: LabelForUnit): CommandDraft {
    const { matchId } = intent;
    if (snapshot?.matchId !== matchId) snapshot = null;
    const base = { matchId, source: 'agent' } as const;
    if ('protocolId' in intent)
      return {
        ...base,
        target: terms.protocol,
        targetId: String(intent.protocolId),
        action:
          (intent.action.type === 'activate_protocol' ? terms.activate : terms.select) +
          localizedProtocol(intent.protocolId),
      };
    if ('buildingId' in intent) {
      const { action } = intent;
      const building = snapshot?.buildings?.find(building => building.instanceId === intent.buildingId);
      if (action.type === 'sell' || action.type === 'repair' || action.type === 'rally' || 'itemId' in action)
        return {
          ...base,
          target: (building && gameName(building.name)) ?? terms.building,
          targetId: intent.buildingId,
          ...productionAction(action, building),
        };
      if (action.type === 'upgrade_clearance') {
        return {
          ...base,
          target: (building && gameName(building.name)) ?? terms.alliedYard,
          targetId: intent.buildingId,
          action: terms.upgrade,
          details: [intent.label],
        };
      }
      if (action.type === 'train') {
        return {
          ...base,
          target: (building && gameName(building.name)) ?? factoryName(action.kind) ?? terms.factory,
          targetId: intent.buildingId,
          action: trainLabel(localizedProduct(action.kind), action.count),
          details: [intent.label],
        };
      }
      const details = [intent.label];
      if (action.type === 'place') details.push(terms.world + point(action.position));
      return {
        ...base,
        target: (building && gameName(building.name)) ?? terms.yard,
        targetId: intent.buildingId,
        action: (action.type === 'build' ? terms.build : terms.place) + localizedProduct(action.kind),
        details,
      };
    }
    const unit = findUnit(snapshot, intent.unitId);
    const task = intent.label;
    const order = intent.action;
    if (order.type === 'evacuate')
      return {
        ...base,
        target: order.containment === 'transported' ? terms.transport : terms.garrison,
        targetId: order.containerId,
        action: unitActionLabels.evacuate,
        details: [task, terms.passengers + order.passengers.map(p => p.id).join(terms.separator)],
      };
    const action =
      order.type === 'return_to_base'
        ? { action: terms.returnBase }
        : order.type === 'deploy_core'
          ? { action: terms.deploy + localizedProduct(order.buildingTypeId) }
          : order.type === 'deploy'
            ? { action: terms.deployYard }
            : unitAction(order, unit);
    return {
      ...base,
      target: labelForUnit?.(matchId, intent.unitId) ?? (unit && gameName(unit.name)) ?? terms.unit,
      targetId: intent.unitId,
      action: action.action,
      details: [task, ...(action.details ?? [])],
    };
  }

  function describe(action: Action): string {
    switch (action.type) {
      case 'pause':
      case 'resume':
      case 'cancel':
        return action.buildingId + ' ' + productionAction(action, undefined).action + ' ' + action.itemId;
      case 'use_ability':
        return action.unitId + ' ' + terms.useAbility + ' ' + action.abilityId;
      case 'repair':
        return action.buildingId + (action.enabled ? ' ' + terms.startRepair : ' ' + terms.endRepair);
      case 'sell':
        return action.buildingId + ' ' + terms.sell;
      case 'upgrade_clearance':
        return action.buildingId + ' ' + terms.upgrade;
      case 'select_protocol':
        return terms.selectProtocol + ' ' + localizedProtocol(action.protocolId);
      case 'activate_protocol':
        return terms.activateProtocol + ' ' + localizedProtocol(action.protocolId);
      case 'move':
        return (
          action.unitId +
          ' ' +
          (action.mode ? moveLabels[action.mode] : terms.move) +
          terms.to +
          action.target.x +
          ', ' +
          action.target.y +
          ')'
        );
      case 'rally':
        return action.buildingId + ' ' + terms.rally + ' (' + point(action.target) + ')';
      case 'route':
        return action.unitId + ' ' + routeLabels[action.mode] + ' · ' + action.steps.length + terms.steps;
      case 'group':
        return (
          describe({ ...action.order, unitId: action.unitId }) +
          terms.groupOf +
          (action.members.length + 1) +
          terms.unitCount
        );
      case 'formation':
        return (
          action.unitId + terms.plus + (action.members.length + 1) + terms.formationTo + point(action.target) + ')'
        );
      case 'stop':
      case 'scatter':
        return action.unitId + ' ' + unitActionLabels[action.type];
      case 'evacuate':
        return action.unitId + terms.container + unitActionLabels.evacuate;
      case 'set_stance':
        return action.unitId + ' ' + terms.stance + ' ' + stances[action.stance];
      case 'set_mode':
        return action.unitId + (action.alternate ? ' ' + terms.alternate : ' ' + terms.normal);
      case 'attack':
        return action.unitId + ' ' + terms.attack + ' ' + action.targetId;
      case 'return_to_base':
        return action.unitId + ' ' + terms.returnBase;
      case 'deploy_core':
        return action.unitId + ' ' + terms.deployCore;
      case 'deploy':
        return action.unitId + ' ' + terms.deployYard;
      case 'train':
        return action.buildingId + ' ' + trainLabel(localizedProduct(action.kind), action.count);
      case 'build':
        return action.buildingId + ' ' + terms.build + localizedProduct(action.kind);
      case 'place':
        return action.buildingId + ' ' + terms.place + localizedProduct(action.kind);
    }
  }

  return { describe, describeManual, describeAgent, unitActionLabels, routeLabels, moveLabels };
}

export const { describe, describeManual, describeAgent, unitActionLabels, routeLabels, moveLabels } =
  createCommandLabels();
