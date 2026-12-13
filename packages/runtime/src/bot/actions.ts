import type { Action, Snapshot, Unit } from '../../../sdk/src';
import { validTask } from '../../../sdk/src/action-manager';
import { inspectSite } from '../../../sdk/src/placement';
import { controllableUnit, type FrameContext, type Intent, type ReadyFrame } from '../core/contracts';
import { productionInput } from '../core/production-planner';
import { validWorldPoint } from '../core/placement';

export function snapshotForBot({ frame, mode, units }: Pick<FrameContext, 'frame' | 'mode' | 'units'>,
  blocked: ReadonlySet<string>, manual: ReadonlySet<string>): Snapshot {
  const { world, canControl, canTrain, canBuild } = frame;
  const reserved = units.reserved();
  const local: Unit[] = [];
  for (const unit of [...world.soldiers.values(), ...world.dedicatedScouts?.values() ?? []]) {
    if (unit.kind) local.push({ ...unit, kind: unit.kind, available: canControl && !reserved.has(unit.id) && !blocked.has('unit:' + unit.id) });
  }
  const producers = [...world.production?.producers.values() ?? []].map(producer => ({
    id: producer.id, queue: producer.queue, costs: Object.fromEntries(producer.options),
    available: canTrain && !manual.has(producer.id) && !blocked.has('production'),
  }));
  const yards = [...world.construction?.yards.values() ?? []].map(yard => ({
    id: yard.id, queue: yard.queue, costs: Object.fromEntries(yard.costs),
    position: yard.position, disabled: [...yard.disabled ?? []],
    available: canBuild && !manual.has(yard.id) && !blocked.has('production'),
  }));
  return {
    matchId: world.matchId, sequence: world.sequence, capturedAt: world.capturedAt, mode, roster: world.roster, source: world.source,
    capabilities: { canControl, canTrain, canBuild }, units: local, observedUnits: world.observedUnits ?? [],
    enemies: world.visibleEnemies, buildings: world.buildings ?? [], producers, yards,
    structures: world.construction?.owned ?? [], constructionComplete: world.construction?.complete,
    navigationGrid: world.navigationGrid,
    terrain: world.terrain,
    economy: { ...productionInput(world), power: world.power },
  };
}

const names = { peacekeeper: '维和步兵', javelin: '标枪导弹兵', attack_dog: '警犬',
  power_plant: '发电厂', barracks: '训练营', refinery: '精炼厂' };
const directions = { up: '上', down: '下', left: '左', right: '右' };

export function describe(action: Action): string {
  switch (action.type) {
    case 'move': return action.unitId + ' 向' + directions[action.direction] + '移动';
    case 'hold_ground': return action.unitId + ' 固守';
    case 'train': return action.buildingId + ' 训练' + names[action.kind];
    case 'build': return action.buildingId + ' 建造' + names[action.kind];
    case 'place': return action.buildingId + ' 放置' + names[action.kind];
  }
}

export function validAction(action: Action): boolean {
  if (!action || typeof action !== 'object') return false;
  if (action.task !== undefined && !validTask(action.task)) return false;
  switch (action.type) {
    case 'move':
    case 'hold_ground':
      return !('buildingId' in action) && typeof action.unitId === 'string' && (action.type === 'hold_ground'
        || typeof action.direction === 'string' && Object.hasOwn(directions, action.direction));
    case 'train':
      return !('unitId' in action) && typeof action.buildingId === 'string' && ['peacekeeper', 'javelin', 'attack_dog'].includes(action.kind);
    case 'build':
    case 'place':
      return !('unitId' in action) && typeof action.buildingId === 'string' && ['power_plant', 'barracks', 'refinery'].includes(action.kind)
        && (action.autoSite === undefined || typeof action.autoSite === 'boolean')
        && !!action.position && validWorldPoint(action.position);
    default: return false;
  }
}

/** Recheck the actor and its relevant state before binding a slow decision to the latest frame. */
export function toIntent(action: Action, source: Snapshot, frame: ReadyFrame, label: string): Intent | undefined {
  const { world } = frame;
  const { matchId, sequence } = world;
  if (matchId !== source.matchId || world.capturedAt - source.capturedAt > 1000) return;
  if (action.type === 'move' || action.type === 'hold_ground') {
    const { unitId } = action;
    const before = source.units.find(item => item.id === unitId);
    const unit = controllableUnit(world, unitId);
    if (!before?.available || !unit || before.kind !== unit.kind || before.stance !== unit.stance) return;
    if (action.type === 'hold_ground' && (!unit.stance || unit.stance === 'hold_ground')) return;
    if (action.type === 'move' && Math.hypot(before.position.x - unit.position.x, before.position.y - unit.position.y) > 10) return;
    return { matchId, sequence, unitId, reason: 'task', label,
      action: action.type === 'move' ? { type: 'move', direction: action.direction } : { type: 'hold_ground' } };
  }
  const { buildingId } = action;
  const production = world.production;
  const reserve = action.task?.reserveCredits ?? 0;
  if (action.type === 'train') {
    const before = source.producers.find(item => item.id === buildingId);
    const producer = production?.producers.get(buildingId);
    const cost = producer?.options.get(action.kind);
    if (!before?.available || before.queue?.length !== 0 || before.costs[action.kind] !== cost
      || !source.economy.complete || source.economy.credits === null
      || !production?.complete || production.credits === null || cost === undefined || producer?.queue?.length !== 0
      || cost + reserve > production.credits - production.remainingQueueCost
      || cost + reserve > source.economy.credits - source.economy.remainingQueueCost) return;
    return { matchId, sequence, buildingId, label, action: { type: 'train', kind: action.kind } };
  }
  const { kind, position } = action;
  const yard = world.construction?.yards.get(buildingId);
  const cost = yard?.costs.get(kind);
  const previous = source.yards.find(item => item.id === buildingId);
  if (!world.construction?.complete || source.constructionComplete !== true || !previous?.available || previous.costs[kind] !== cost
    || !yard || cost === undefined
    || [...source.structures, ...world.construction.owned].some(item => Math.hypot(item.position.x - position.x, item.position.y - position.y) <= 75)
    || world.buildings?.some(item => Math.hypot(item.position.x - position.x, item.position.y - position.y) <= 1)) return;
  if (action.autoSite && (!previous.position || inspectSite(source, previous.position, kind, position)
    || inspectSite({ terrain: world.terrain, navigationGrid: world.navigationGrid, buildings: world.buildings ?? [],
      structures: world.construction.owned, enemies: world.visibleEnemies }, yard.position, kind, position))) return;
  if (action.type === 'place') {
    if (!previous.queue.some(item => item.kind === kind && item.ready)
      || !yard.queue.some(item => item.kind === kind && item.ready)) return;
    return { matchId, sequence, buildingId, label, action: { type: 'place', kind, position } };
  }
  if (previous.queue.length !== 0 || previous.disabled?.includes(kind)
    || yard.queue.length || yard.disabled?.has(kind) || !production?.complete || production.credits === null
    || !source.economy.complete || source.economy.credits === null
    || cost + reserve > production.credits - production.remainingQueueCost
    || cost + reserve > source.economy.credits - source.economy.remainingQueueCost) return;
  return { matchId, sequence, buildingId, label, action: { type: 'build', kind } };
}
