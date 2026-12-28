import { arrivalRadius, destinationReason } from '../../../sdk/src/unit-actions';
import type { Movement, Point } from '../../../sdk/src';
import { controllableUnit, type Intent, type WorldView } from './contracts';

export const stallMs = 5000;
export const startDistance = 5;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

interface Journey {
  intent: Intent;
  movement: Movement;
  last: Point;
  changedAt: number;
  retries: number;
  previous?: Journey;
}

/** Commands finish once motion starts. Journeys continue independently for each unit. */
export class MoveTracker {
  private readonly active = new Map<string, Journey>();

  snapshot() {
    return new Map(Array.from(this.active, ([id, entry]) => [id, entry.movement]));
  }

  clear() {
    this.active.clear();
  }

  interrupt(id: string) {
    const entry = this.active.get(id);
    if (entry) entry.movement = { ...entry.movement, state: 'interrupted' };
  }

  canStart(id: string, target: Point, world: WorldView, mode?: Movement['mode']) {
    const unit = controllableUnit(world, id);
    return !!unit && !destinationReason(unit.position, target, this.active.get(id)?.movement, mode);
  }

  start(intent: Intent, world: WorldView) {
    if (!('unitId' in intent) || intent.action.type !== 'move') return;
    const unit = controllableUnit(world, intent.unitId);
    if (!unit) return;
    const target = intent.action.target;
    const previous = this.active.get(unit.id);
    const retry =
      previous?.movement.state === 'stuck' &&
      previous.movement.mode === intent.action.mode &&
      distance(previous.movement.target, target) <= arrivalRadius;
    this.active.set(unit.id, {
      intent,
      previous,
      movement: { target, state: 'submitted', ...(intent.action.mode && { mode: intent.action.mode }) },
      last: unit.position,
      changedAt: world.capturedAt,
      retries: retry ? 1 : 0,
    });
  }

  finish(intent: Intent, outcome: 'confirmed' | 'failed' | 'not_sent' | 'stuck') {
    if (!('unitId' in intent)) return;
    const entry = this.active.get(intent.unitId);
    if (!entry || entry.movement.state === 'interrupted') return;
    if (entry.intent !== intent) {
      if (outcome === 'confirmed') this.interrupt(intent.unitId);
      return;
    }
    const previous = entry.previous;
    entry.previous = undefined;
    if (outcome === 'not_sent') {
      if (previous) this.active.set(intent.unitId, previous);
      else this.active.delete(intent.unitId);
    } else if (outcome !== 'confirmed') {
      entry.movement = { ...entry.movement, state: entry.retries ? 'failed' : outcome };
      return entry.movement.state;
    }
  }

  observe(world: WorldView) {
    for (const [id, entry] of this.active) {
      const unit = controllableUnit(world, id);
      if (entry.intent.matchId !== world.matchId || !unit || (unit.health?.current ?? 1) <= 0) {
        this.active.delete(id);
        continue;
      }
      const { state, target } = entry.movement;
      if (state !== 'submitted' && state !== 'moving' && state !== 'stuck') continue;
      if (distance(unit.position, target) <= arrivalRadius) {
        entry.movement = { ...entry.movement, state: 'arrived' };
        continue;
      }
      // Starting a detour only takes a small displacement. After that, small
      // oscillations around a blocked point must not reset the stall timer.
      const threshold = state === 'submitted' ? startDistance : arrivalRadius;
      if (distance(unit.position, entry.last) >= threshold) {
        entry.movement = { ...entry.movement, state: 'moving' };
        entry.last = unit.position;
        entry.changedAt = world.capturedAt;
      } else if (world.capturedAt - entry.changedAt >= stallMs) {
        entry.movement = { ...entry.movement, state: entry.retries ? 'failed' : 'stuck' };
      }
    }
  }
}
