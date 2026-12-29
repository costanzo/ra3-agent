import {
  attackOrderReason,
  terrainAt,
  unitActionReason,
  type Snapshot,
  type Unit,
  type Vehicle,
  type Point,
  type Action,
  type CommandResult,
} from '@ra3-agent/sdk';
import { distance, harvester } from '../../allied-infantry-rush/src/config';
import { towerOf } from '../../allied-infantry-rush/src/towers';

export type Fighter = Unit | Vehicle;
type Enemy = Snapshot['enemies'][number];
type Site = Snapshot['buildings'][number];
export type Target = Enemy | Site;
type Attack = Extract<Action, { type: 'attack' }>;
export const alive = (t: Target) => (t.health?.current ?? 1) > 0;
export const flying = (e: Enemy) => !!e.airborne || e.typeId === '0x12E7D7A4';
export const tengu = (e: Enemy) => e.typeId === '0xC3986ED4' || e.typeId === 'MechaTengu';
const tanks = new Set([
  '0xCEB7DA1F',
  '0xBA8E535F',
  '0x94B3590B',
  '0x07B91527',
  '0x59908E62',
  '0x9E45383C',
  'TsunamiTank',
  'HammerTank',
  'GuardianTank',
]);
export const tank = (e: Enemy) => tanks.has(e.typeId ?? '');
const antiTank = new Set([
  '0x7D0549DD',
  '0xDDACA5DD',
  '0x9C5D3BB8',
  '0x2C358C61',
  '0xD741D327',
  '0x911C7E98',
  '0x52BFE9C5',
]);
const mines = new Set([
  '0x5D02B20C',
  '0xD25BEE6C',
  '0x8ECE261C',
  '0xB8C56CA3',
  '0xD28A8AB1',
  '0x301A7EAE',
  '0xC45AAEAB',
  '0xA6449D0A',
  '0x1FA7A15A',
  'refinery',
  'AlliedRefinery',
]);
const factories = new Set([
  '0xA689B39A',
  '0x144D8BAC',
  '0xD50C222E',
  '0x351C460D',
  '0x236185A4',
  '0x8209C058',
  '0x3DC8001A',
  '0x5B66BA3F',
  '0x3C9FFD45',
  'war_factory',
  'SovietWarFactory',
]);
export const water = (f: Snapshot, p: Point) => terrainAt(f, p).surface === 'water';
export const sea = (f: Snapshot, t: Target) => !flying(t) && water(f, t.position);
const hp = (t: Target) => (t.health && t.health.max > 0 ? t.health.current / t.health.max : 1);
function rank(t: Target) {
  if ('ownership' in t) {
    if (towerOf(t)) return 5;
    if (mines.has(t.typeId ?? '')) return 7;
    if (factories.has(t.typeId ?? '')) return 8;
    return t.constructionYard ? 9 : 10;
  }
  if (antiTank.has(t.typeId ?? '') || tank(t)) return 0;
  if (tengu(t) || flying(t)) return 1;
  if (harvester(t)) return 4;
  return t.targetKind === 'vehicle' ? 2 : 3;
}

// One shared ranking per frame. A unit may shoot another legal threat when it
// can't reach the preferred target. Never turn a fog memory into an attack ID.
export function contacts(frame: Snapshot, center: Point) {
  const targets: Target[] = [
    ...frame.enemies.filter(e => e.targetable !== false),
    ...frame.buildings.filter(b => b.ownership === 'enemy'),
  ];
  const score = (t: Target) => rank(t) + 0.65 * hp(t) + distance(t.position, center) / 1200;
  return targets.filter(t => alive(t) && t.id && t.playerId !== undefined).sort((a, b) => score(a) - score(b));
}

export function objective(frame: Snapshot, targets: Target[], center: Point) {
  const buildings = targets.filter((t): t is Site => 'ownership' in t && !water(frame, t.position));
  const towers = buildings.flatMap(t => towerOf(t) ?? []);
  const exposed = buildings.filter(
    t => rank(t) <= 8 && !towerOf(t) && !towers.some(tower => distance(tower.position, t.position) < tower.radius),
  );
  const miner = targets.find(
    t => !('ownership' in t) && harvester(t) && !sea(frame, t) && distance(center, t.position) < 450,
  );
  return miner ?? exposed[0];
}

function attack(frame: Snapshot, u: Fighter, t: Target, previewAlternate: boolean): Attack | undefined {
  if (!t.id || t.playerId === undefined) return;
  if (flying(t) && u.kind !== 'ifv' && u.kind !== 'javelin') return;
  const a: Attack = {
    type: 'attack',
    unitId: u.id,
    playerId: t.playerId,
    targetId: t.id,
    targetType: 'ownership' in t ? 'building' : 'unit',
  };
  // Preview a mode change without granting the current weapon its future range.
  const reason = previewAlternate
    ? attackOrderReason(frame, { ...u, alternateMode: true }, a)
    : unitActionReason(frame, a);
  if (!reason) return a;
}

function preference(u: Fighter, t: Target) {
  if ('ownership' in t) return 4;
  if (flying(t)) return u.kind === 'ifv' ? 0 : 2;
  if (t.targetKind === 'infantry')
    return u.kind === 'peacekeeper' || u.kind === 'riptide' || u.kind === 'attack_dog' ? 0 : 3;
  return 1;
}

const key = (a: Attack) => [a.unitId, a.playerId, a.targetType, a.targetId].join('/');

export class FireControl {
  private readonly last = new Map<string, { key: string; until: number }>();
  private readonly cooldown = new Map<string, number>();
  private readonly rejectedModes = new Set<string>();
  private now = 0;

  feedback({ action, status, retryable }: CommandResult) {
    if (!('unitId' in action)) return;
    const denied = status === 'rejected' || (status === 'skipped' && retryable === false);
    if (action.type === 'set_mode' && denied) this.rejectedModes.add(action.unitId + '/' + action.alternate);
    if (status === 'skipped' && !denied) return;
    this.last.delete(action.unitId);
    if (action.type !== 'attack') return;
    if (denied) this.cooldown.set(key(action), retryable ? this.now + 3000 : Infinity);
    else
      this.last.set(action.unitId, {
        key: key(action),
        until: this.now + (action.targetType === 'building' ? 4500 : 2000),
      });
  }

  begin(frame: Snapshot) {
    this.now = frame.capturedAt;
    for (const [id, t] of this.cooldown) if (t <= this.now) this.cooldown.delete(id);
  }

  choose(frame: Snapshot, u: Fighter, targets: Target[], previewAlternate = false) {
    const sorted = targets.slice().sort((a, b) => preference(u, a) - preference(u, b));
    for (const target of sorted) {
      const order = attack(frame, u, target, previewAlternate);
      if (order && !this.cooldown.has(key(order))) return { order, target };
    }
  }

  active(order: Attack) {
    const previous = this.last.get(order.unitId);
    return previous && previous.until > this.now && previous.key === key(order);
  }

  switchable(u: Pick<Fighter, 'id' | 'alternateMode'>, alternate: boolean) {
    return u.alternateMode !== undefined && !this.rejectedModes.has(u.id + '/' + alternate);
  }
}
