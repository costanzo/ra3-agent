import { gameObject, queryType, unitProfile, weaponLoadout } from './catalog';
import type { Point } from './index';

interface Item {
  readonly position: Point;
  readonly typeId?: string;
  readonly available: boolean;
  readonly healthPercentage?: number;
}

type Target = Point | { readonly position: Point };

// The generic construction_yard selector spans factions. A specific template does not.
function matchesType(requested: string) {
  const definition = gameObject(requested);
  // The two Riptide producers share a short name, but their template IDs are distinct.
  if (definition?.category === 'unit' && (requested === definition.template || requested === definition.id))
    return (id: string | undefined) => gameObject(id) === definition;
  const key = queryType(requested);
  return (id: string | undefined) => (definition?.yard ? gameObject(id) === definition : queryType(id) === key);
}

function valid(point: Point) {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

/** Frame-local query results. All operations preserve source order unless explicitly sorted. */
export class Collection<T extends Item> implements Iterable<T> {
  readonly items: readonly T[];

  constructor(items: readonly T[]) {
    this.items = Object.freeze([...items]);
    Object.freeze(this);
  }

  [Symbol.iterator]() {
    return this.items[Symbol.iterator]();
  }
  get count() {
    return this.items.length;
  }
  get exists() {
    return this.count > 0;
  }
  get first(): T | undefined {
    return this.items[0];
  }
  get available() {
    return new Collection(this.items.filter((item): item is T & { readonly available: true } => item.available));
  }
  get damaged() {
    return this.filter(item => item.healthPercentage !== undefined && item.healthPercentage < 1);
  }

  filter(predicate: (item: T) => boolean) {
    return new Collection(this.items.filter(predicate));
  }
  map<U>(select: (item: T) => U) {
    return this.items.map(select);
  }
  take(n: number) {
    return new Collection(this.items.slice(0, Math.max(0, Math.trunc(n))));
  }
  ofType(type: string) {
    const matches = matchesType(type);
    return this.filter(item => matches(item.typeId));
  }
  /** Include all production variants and alternate forms of the requested unit. */
  ofFamily(type: string) {
    const family = unitProfile(type)?.family;
    return this.filter(item => family !== undefined && unitProfile(item.typeId)?.family === family);
  }
  /** EA KindOf is static. For example, SUBMARINE includes a transformed Sky-Wing. */
  withTag(tag: string) {
    return this.filter(item => weaponLoadout(item.typeId)?.kindOf.includes(tag) === true);
  }
  excludeType(type: string) {
    const matches = matchesType(type);
    return this.filter(item => !matches(item.typeId));
  }

  get center(): Point | undefined {
    let x = 0,
      y = 0,
      count = 0;
    for (const { position } of this) {
      if (!valid(position)) continue;
      x += position.x;
      y += position.y;
      count++;
    }
    return count ? { x: x / count, y: y / count } : undefined;
  }

  private *distances(target: Target) {
    const point = 'position' in target ? target.position : target;
    if (!valid(point)) return;
    for (const item of this) {
      const distance = Math.hypot(item.position.x - point.x, item.position.y - point.y);
      if (Number.isFinite(distance)) yield { item, distance };
    }
  }

  private extreme(target: Target, nearest: boolean): T | undefined {
    let best: T | undefined;
    let bound = nearest ? Infinity : -Infinity;
    for (const { item, distance } of this.distances(target)) {
      if (nearest ? distance < bound : distance > bound) {
        bound = distance;
        best = item;
      }
    }
    return best;
  }

  closestTo(target: Target) {
    return this.extreme(target, true);
  }
  furthestFrom(target: Target) {
    return this.extreme(target, false);
  }

  withinDistance(target: Target, radius: number) {
    const result: T[] = [];
    if (Number.isFinite(radius) && radius >= 0) {
      for (const { item, distance } of this.distances(target)) {
        if (distance <= radius) result.push(item);
      }
    }
    return new Collection(result);
  }

  sortedByDistance(target: Target) {
    return new Collection([...this.distances(target)].sort((a, b) => a.distance - b.distance).map(row => row.item));
  }
}
