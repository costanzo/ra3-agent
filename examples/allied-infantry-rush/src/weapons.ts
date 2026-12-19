import type { Action, Snapshot, Unit } from '@ra3-agent/sdk';
import { rush } from './config';

type Mode = Extract<Action, { type: 'set_mode' }>;

export class Weapons {
  private readonly health = new Map<string, number>();
  private readonly shieldUntil = new Map<string, number>();
  private readonly refused = new Set<string>();

  observe(frame: Snapshot, units: Unit[]) {
    for (const u of units) {
      if (u.kind !== 'peacekeeper' || !u.health || u.alternateMode === undefined) continue;
      const previous = this.health.get(u.id);
      this.health.set(u.id, u.health.current);
      // Damage, not low health alone, starts a short shield window. Sustained fire
      // cannot indefinitely extend it and prevent the squad firing back.
      const until = this.shieldUntil.get(u.id);
      if (previous !== undefined && u.health.current < previous && !u.alternateMode
        && (until === undefined || frame.capturedAt >= until + rush.shieldRecoveryMs)) {
        this.shieldUntil.set(u.id, frame.capturedAt + rush.shieldMs);
      }
    }
  }

  refuse(action: Mode) {
    this.refused.add(action.unitId + '/' + action.alternate);
  }

  order(frame: Snapshot, unit: Unit, lock: boolean): Mode | undefined {
    if (frame.source !== 'native' || unit.alternateMode === undefined || unit.kind === 'attack_dog') return;
    const alternate = unit.kind === 'javelin' ? lock : frame.capturedAt < (this.shieldUntil.get(unit.id) ?? 0);
    if (unit.alternateMode === alternate || this.refused.has(unit.id + '/' + alternate)) return;
    return { type: 'set_mode', unitId: unit.id, alternate };
  }
}
