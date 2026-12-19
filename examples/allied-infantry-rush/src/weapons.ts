import type { Action, Point, Snapshot, Unit } from '@ra3-agent/sdk';
import { distance, rush } from './config';

type Mode = Extract<Action, { type: 'set_mode' }>;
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

  observe(frame: Snapshot, units: Unit[], objective?: Point) {
    const sites = frame.buildings.filter(b => b.ownership === 'enemy' && (b.health?.current ?? 1) > 0)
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
        const site = sites.filter(p => distance(u.position, p) <= rush.underFire.siteRadius)
          .sort((a, b) => distance(u.position, a) - distance(u.position, b))[0];
        if (site) this.firefights.set(u.id, { site, since: frame.capturedAt, lastHit: frame.capturedAt });
      }
      // Damage, not low health alone, starts a short shield window. Sustained fire
      // cannot indefinitely extend it and prevent the squad firing back.
      const until = this.shieldUntil.get(u.id);
      if (u.alternateMode === false
        && (until === undefined || frame.capturedAt >= until + rush.shieldRecoveryMs)) {
        this.shieldUntil.set(u.id, frame.capturedAt + rush.shieldMs);
      }
    }
  }

  underFire(unit: Unit) { return this.firefights.get(unit.id); }

  refuse(action: Mode) {
    this.refused.add(action.unitId + '/' + action.alternate);
  }

  order(frame: Snapshot, unit: Unit, lock: boolean, returnFire = false): Mode | undefined {
    if (frame.source !== 'native' || unit.alternateMode === undefined || unit.kind === 'attack_dog') return;
    const alternate = unit.kind === 'javelin' ? lock : !returnFire && frame.capturedAt < (this.shieldUntil.get(unit.id) ?? 0);
    if (unit.alternateMode === alternate || this.refused.has(unit.id + '/' + alternate)) return;
    return { type: 'set_mode', unitId: unit.id, alternate };
  }
}
