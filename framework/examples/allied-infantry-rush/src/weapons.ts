import {
  attackOrderReason,
  attackProfile,
  unitActionReason,
  type Action,
  type CommandResult,
  type Point,
  type Snapshot,
  type Unit,
} from '@ra3-agent/sdk';
import { distance, rush } from './config';

type Mode = Extract<Action, { type: 'set_mode' }>;
type Attack = Extract<Action, { type: 'attack' }>;
type Target = Snapshot['enemies'][number] | Snapshot['buildings'][number];
const key = (a: Attack) => [a.unitId, a.targetType ?? 'unit', a.playerId, a.targetId].join('/');

// Threats interrupt a siege when the regular weapon can engage after switching back.
export function primaryRange(u: Unit, target?: Target) {
  if (u.directAttack) return attackProfile({ ...u, alternateMode: false }, target)?.orderRange ?? 0;
  return u.kind === 'attack_dog' ? 0 : rush.firingDistance[u.kind] + 15;
}

export type UnderFire = {
  site: Point;
  since: number;
  lastHit: number;
  move?: { target: Point; at: number; counter: boolean };
};

export class Weapons {
  private readonly health = new Map<string, number>();
  private readonly firefights = new Map<string, UnderFire>();
  private readonly shieldUntil = new Map<string, number>();
  private readonly refused = new Set<string>();
  private readonly refusedTargets = new Set<string>();
  private readonly firing = new Map<string, { order: Attack; at: number; hp?: number }>();
  private now?: number;

  observe(frame: Snapshot, units: Unit[], objective?: Point) {
    this.now = frame.source === 'native' ? frame.capturedAt : undefined;
    for (const [id, shot] of this.firing) {
      const u = units.find(u => u.id === id);
      if (!u || attackOrderReason(frame, u, shot.order)) {
        this.firing.delete(id);
        continue;
      }
      const { targetType = 'unit', playerId, targetId } = shot.order;
      const targets = targetType === 'building' ? frame.buildings : frame.enemies;
      const hp = targets.find(t => t.playerId === playerId && t.id === targetId)?.health?.current;
      if (hp !== undefined && shot.hp !== undefined && hp < shot.hp) shot.at = frame.capturedAt;
      shot.hp = hp;
      if (frame.capturedAt - shot.at >= rush.retargetMs[targetType]) this.firing.delete(id);
    }
    const sites = frame.buildings
      .filter(b => b.ownership === 'enemy' && (b.health?.current ?? 1) > 0)
      .map(b => b.position);
    if (objective) sites.push(objective);
    for (const [id, fight] of this.firefights) {
      if (frame.capturedAt - fight.lastHit >= rush.underFire.quietMs || frame.manualUnits?.includes(id)) {
        this.firefights.delete(id);
      }
    }
    for (const u of units) {
      if (u.kind !== 'peacekeeper' || !u.health) continue;
      const previous = this.health.get(u.id);
      this.health.set(u.id, u.health.current);
      if (previous === undefined || u.health.current >= previous) continue;
      // A hit is observable even when the native shield toggle is unavailable.
      const fight = this.firefights.get(u.id);
      if (fight) fight.lastHit = frame.capturedAt;
      else {
        const site = sites
          .filter(p => distance(u.position, p) <= rush.underFire.siteRadius)
          .sort((a, b) => distance(u.position, a) - distance(u.position, b))[0];
        if (site) this.firefights.set(u.id, { site, since: frame.capturedAt, lastHit: frame.capturedAt });
      }
      // Damage, not low health alone, starts a short shield window. Sustained fire
      // cannot indefinitely extend it and prevent the squad firing back.
      const until = this.shieldUntil.get(u.id);
      if (u.alternateMode === false && (until === undefined || frame.capturedAt >= until + rush.shieldRecoveryMs)) {
        this.shieldUntil.set(u.id, frame.capturedAt + rush.shieldMs);
      }
    }
  }

  underFire(unit: Unit) {
    return this.firefights.get(unit.id);
  }

  // Proposals that lost arbitration have not been sent. Start the firing window
  // only on real feedback, and release it on an intervening move or mode change.
  feedback({ action, status, retryable }: CommandResult) {
    if (!('unitId' in action)) return;
    const rejected = status === 'rejected' || (status === 'skipped' && retryable === false);
    if (action.type === 'set_mode' && rejected) this.refused.add(action.unitId + '/' + action.alternate);
    if (this.now === undefined) return;
    if (action.type === 'attack' && rejected) this.refusedTargets.add(key(action));
    if (status === 'skipped' && !rejected) return;
    if (action.type === 'attack' && !rejected) {
      this.firing.set(action.unitId, { order: action, at: this.now });
    } else this.firing.delete(action.unitId);
  }

  firingAt(action: Attack) {
    const shot = this.firing.get(action.unitId);
    return shot && key(shot.order) === key(action);
  }

  canLock(frame: Snapshot, u: Unit, target: Snapshot['buildings'][number]) {
    if (u.kind !== 'javelin' || u.alternateMode === undefined || this.refused.has(u.id + '/true')) return false;
    const lock = attackProfile({ ...u, alternateMode: true }, target);
    const gap = distance(u.position, target.position);
    if (!lock || gap < lock.minimumOrderRange || gap > lock.orderRange) return false;
    // Keep the legacy firing arc for stance-only units and unavailable building orders.
    return gap <= rush.firingDistance.javelin + 15 || !!this.attack(frame, u, target, true);
  }

  attack(frame: Snapshot, u: Unit, target?: Target, previewMode?: boolean): Attack | undefined {
    if (!frame.capabilities.directAttack || !target?.id || target.playerId === undefined) return;
    const action: Attack = {
      type: 'attack',
      unitId: u.id,
      playerId: target.playerId,
      targetId: target.id,
      ...('ownership' in target && { targetType: 'building' as const }),
    };
    if (this.refusedTargets.has(key(action))) return;
    const reason =
      previewMode !== undefined && previewMode !== u.alternateMode
        ? attackOrderReason(frame, { ...u, alternateMode: previewMode }, action)
        : unitActionReason(frame, action);
    if (!reason) return action;
  }

  order(frame: Snapshot, unit: Unit, lock: boolean, returnFire = false): Mode | undefined {
    if (frame.source !== 'native' || unit.alternateMode === undefined || unit.kind === 'attack_dog') return;
    const alternate =
      unit.kind === 'javelin' ? lock : !returnFire && frame.capturedAt < (this.shieldUntil.get(unit.id) ?? 0);
    if (unit.alternateMode === alternate || this.refused.has(unit.id + '/' + alternate)) return;
    return { type: 'set_mode', unitId: unit.id, alternate };
  }
}
