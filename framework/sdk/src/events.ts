import type { Location, Structure } from './index';
import type { World, WorldUnit } from './world';

export interface GameEnd {
  readonly matchId: string;
  readonly reason?: 'left_match' | 'match_changed';
  /** The host observed the match ending or changing. No victory signal is available. */
  readonly result: 'unknown';
}

export type WorldEvent =
  | {
      readonly type:
        | 'unit_appeared'
        | 'unit_disappeared'
        | 'enemy_spotted'
        | 'enemy_lost'
        | 'unit_created'
        | 'unit_destroyed'
        | 'production_completed';
      readonly unit: WorldUnit;
    }
  | {
      readonly type: 'unit_owner_changed' | 'unit_containment_changed';
      readonly unit: WorldUnit;
      readonly previous: WorldUnit;
    }
  | { readonly type: 'building_started'; readonly kind: Structure; readonly yardId: string }
  | { readonly type: 'building_completed'; readonly kind: Structure; readonly position: Location }
  | { readonly type: 'power_shortage' | 'power_restored'; readonly generated: number; readonly consumed: number };

export function eventSupport(world: World) {
  const demo = world.game.source === 'demo';
  return {
    unitCreated: demo,
    productionCompleted: demo,
    unitDestroyed: demo,
    construction: world.self.production.constructionComplete === true,
    power: world.self.economy.power !== undefined,
    gameResult: false,
  } as const;
}

function unitIndex(world: World) {
  const byOwner = new Map<string, WorldUnit>();
  const unique = new Map<string, WorldUnit | undefined>();
  for (const unit of [...world.self.units, ...world.allies.units, ...world.enemies.units]) {
    if (!unit.id) continue;
    const key = JSON.stringify([unit.ownership, unit.playerId, unit.id, unit.typeId]);
    byOwner.set(key, unit);
    unique.set(unit.id, unique.has(unit.id) ? undefined : unit);
  }
  return { byOwner, unique };
}

function known(world: World, unit: WorldUnit) {
  if (unit.ownership === 'local') return world.self.unitsComplete !== false;
  const group = unit.ownership === 'enemy' ? world.enemies : world.allies;
  if (world.game.source && !group.rosterKnown) return false;
  return unit.playerId === undefined || world.player(unit.playerId)?.unitsComplete !== false;
}

function unitChanges(before: World, after: World, events: WorldEvent[]) {
  const old = unitIndex(before);
  const current = unitIndex(after);
  const transferred = new Set<WorldUnit>();
  const demo = after.game.source === 'demo';
  for (const [key, unit] of current.byOwner) {
    if (!known(before, unit) || !known(after, unit)) continue;
    const previous = old.byOwner.get(key);
    if (previous) {
      if (previous.contained !== unit.contained) events.push({ type: 'unit_containment_changed', previous, unit });
      if (demo && unit.ownership === 'enemy' && previous.healthPercentage && unit.healthPercentage === 0) {
        events.push({ type: 'unit_destroyed', unit });
      }
      continue;
    }
    const prior = old.unique.get(unit.id!);
    if (
      prior &&
      current.unique.get(unit.id!) &&
      prior.typeId &&
      prior.typeId === unit.typeId &&
      prior.playerId !== undefined &&
      unit.playerId !== undefined &&
      prior.playerId !== unit.playerId &&
      known(before, prior) &&
      known(after, prior)
    ) {
      transferred.add(prior);
      events.push({ type: 'unit_owner_changed', previous: prior, unit });
      continue;
    }
    events.push({ type: unit.ownership === 'enemy' ? 'enemy_spotted' : 'unit_appeared', unit });
    if (
      demo &&
      unit.ownership === 'local' &&
      unit.produced &&
      before.self.unitsComplete &&
      after.self.unitsComplete &&
      !old.unique.has(unit.id!)
    ) {
      events.push({ type: 'unit_created', unit }, { type: 'production_completed', unit });
    }
  }
  for (const [key, unit] of old.byOwner) {
    if (current.byOwner.has(key) || transferred.has(unit) || !known(before, unit) || !known(after, unit)) continue;
    events.push({ type: unit.ownership === 'enemy' ? 'enemy_lost' : 'unit_disappeared', unit });
  }
}

function buildingChanges(before: World, after: World, events: WorldEvent[]) {
  const old = before.self.production;
  const current = after.self.production;
  if (!old.constructionComplete || !current.constructionComplete) return;
  const ready = new Set<Structure>();
  for (const yard of current.yards) {
    const previous = old.yards.find(item => item.id === yard.id);
    if (!previous) continue;
    const kind = yard.queue[0]?.kind;
    if (!previous.queue.length && kind) events.push({ type: 'building_started', kind, yardId: yard.id });
    for (const item of previous.queue) {
      if (item.kind && item.ready && !yard.queue.some(next => next.kind === item.kind && next.ready))
        ready.add(item.kind);
    }
  }
  // A queue disappearing on its own is also consistent with cancellation.
  for (const { kind, position } of current.structures) {
    if (!ready.has(kind)) continue;
    if (
      old.structures.some(b => b.kind === kind && Math.hypot(b.position.x - position.x, b.position.y - position.y) <= 1)
    )
      continue;
    events.push({ type: 'building_completed', kind, position });
    ready.delete(kind);
  }
}

export interface WorldChanges {
  readonly state: 'baseline' | 'continuous' | 'coalesced' | 'ignored';
  readonly events: readonly WorldEvent[];
}

/** Polling can skip a sample. Compare fresh endpoints, never synthesize intermediate states. */
export class WorldDiffer {
  private previous?: World;

  reset() {
    this.previous = undefined;
  }

  update(world: World): WorldChanges {
    const before = this.previous;
    const { sequence, capturedAt, matchId, source } = world.game;
    const sameMatch = before && before.game.matchId === matchId && before.game.source === source;
    if (sameMatch && sequence <= before.game.sequence) return { state: 'ignored', events: [] };
    this.previous = world;
    if (
      !sameMatch ||
      !Number.isFinite(capturedAt - before.game.capturedAt) ||
      capturedAt < before.game.capturedAt ||
      capturedAt - before.game.capturedAt >= 2500
    )
      return { state: 'baseline', events: [] };
    const state = sequence === before.game.sequence + 1 ? 'continuous' : 'coalesced';

    const events: WorldEvent[] = [];
    unitChanges(before, world, events);
    buildingChanges(before, world, events);
    const previous = before.self.economy.power;
    const power = world.self.economy.power;
    if (previous && power) {
      const low = power.generated < power.consumed;
      if (low !== previous.generated < previous.consumed) {
        events.push({
          type: low ? 'power_shortage' : 'power_restored',
          generated: power.generated,
          consumed: power.consumed,
        });
      }
    }
    return { state, events: Object.freeze(events.map(event => Object.freeze(event))) };
  }
}
