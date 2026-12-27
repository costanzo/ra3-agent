import { resourceView, terrainAt, validDestination, type Point, type Snapshot } from '@ra3-agent/sdk';
import { distance, rush } from './config';
import { clearance } from './movement';
import { towerOf, type Tower } from './towers';

type Building = Snapshot['buildings'][number];

// Visible template IDs from the Steam 1.12 building catalog. Unknown buildings remain objectives.
const power = new Set([
  'power_plant',
  '0x309480DD',
  '0x89B86E3D',
  '0x15FB0A56',
  '0x261BE7D9',
  '0xCF8D9F20',
  '0xF0BEBD86',
  '0x524BBD01',
  '0x700FC09A',
  '0x15743D37',
]);
const income = new Set([
  'refinery',
  'AlliedRefinery',
  '0x5D02B20C',
  '0xD25BEE6C',
  '0x8ECE261C',
  '0xB8C56CA3',
  '0xD28A8AB1',
  '0x301A7EAE',
  '0xC45AAEAB',
  '0xA6449D0A',
  '0x1FA7A15A',
]);
const production = new Set([
  'barracks',
  'war_factory',
  'AlliedBarracks',
  'SovietWarFactory',
  '0x04F32965',
  '0xA689B39A',
  '0x144D8BAC',
  '0x509BD329',
  '0x9841C73C',
  '0xD2F9ED39',
  '0x8209C058',
  '0x3DC8001A',
  '0x5B66BA3F',
  '0x3C9FFD45',
  '0x80D4EA1E',
  '0xC8AA2152',
  '0xC1F60C86',
  '0xE8B04E87',
  '0xD50C222E',
  '0x351C460D',
  '0x236185A4',
]);
const walls = new Set(['wall', '0xF8C50039', '0xBF93CE00', '0x296799CF', '0x09435832', '0xA82CF003', '0x0895CAE6']);

function siteKey(b: Building) {
  return b.playerId + '/' + (b.id ?? [b.position.x, b.position.y].join(','));
}

function rank(b: Building, towers: Tower[], front: Point) {
  const type = b.typeId ?? '';
  if (walls.has(type)) return 30;
  const cover = towers.filter(t => distance(t.position, b.position) < t.radius);
  const blocked = towers.some(
    t => clearance(front, b.position, t.position) < t.radius && distance(front, t.position) >= t.radius,
  );
  // Take exposed supply or production first. Prefer the outside tower of a cluster.
  if (towerOf(b)) return 10 + (cover.length - 1) * 2;
  const value =
    power.has(type) && towers.length
      ? 0
      : production.has(type)
        ? 2
        : b.constructionYard
          ? 4
          : income.has(type)
            ? 5
            : power.has(type)
              ? 6
              : 8;
  return value + (cover.length ? 18 : blocked ? 7 : 0);
}

export class Intelligence {
  private readonly sites = new Map<string, Building>();
  private readonly inspecting = new Map<string, number>();
  private readonly visited = new Set<number>();
  private lastContact?: Point;
  private focus?: Building;
  private readonly deferred = new Set<string>();
  private quietSince?: number;
  private committed = false;
  private combined = false;
  private base?: Point;
  private sweep = 0;

  constructor(private readonly includeVehicles = false) {}

  // Fog alone is not evidence that a building disappeared. Require a sustained local check.
  private inspected(frame: Snapshot, key: string, point: Point, tower?: Tower) {
    // Units stop outside a remembered tower. Recheck from the staging line instead of walking into it.
    const radius = tower ? tower.radius + rush.tower.buffer + 40 : rush.inspectRadius;
    const observers = this.includeVehicles ? [...frame.units, ...(frame.vehicles ?? [])] : frame.units;
    if (!observers.some(u => (u.health?.current ?? 1) > 0 && distance(u.position, point) <= radius)) {
      this.inspecting.delete(key);
      return false;
    }
    const since = this.inspecting.get(key) ?? frame.capturedAt;
    this.inspecting.set(key, since);
    const nearby = observers.some(
      u => (u.health?.current ?? 1) > 0 && distance(u.position, point) <= rush.inspectRadius,
    );
    return frame.capturedAt - since >= rush.inspectMs * (tower && !nearby ? 2 : 1);
  }

  update(frame: Snapshot, home: Point, finished = false) {
    const visible = new Set<string>();
    for (const b of frame.buildings) {
      if (b.ownership !== 'enemy') continue;
      const key = siteKey(b);
      this.inspecting.delete(key);
      if ((b.health?.current ?? 1) <= 0) {
        this.sites.delete(key);
        continue;
      }
      visible.add(key);
      this.sites.set(key, b);
      if (b.constructionYard) this.base = b.position;
    }
    for (const [key, site] of this.sites) {
      if (!visible.has(key) && this.inspected(frame, key, site.position, towerOf(site))) this.sites.delete(key);
    }
    const enemy = frame.enemies.find(
      e => (e.health?.current ?? 1) > 0 && distance(e.position, home) > rush.defenseRadius,
    );
    if (enemy) {
      this.lastContact = enemy.position;
      this.inspecting.delete('contact');
    } else if (this.lastContact && this.inspected(frame, 'contact', this.lastContact)) this.lastContact = undefined;

    const starts = (resourceView(frame).enemyStarts ?? []).map(x => x.start).filter(s => distance(s, home) > 250);
    const sites = [...this.sites.values()];
    for (const start of starts) {
      if (sites.some(b => distance(b.position, start) < 500) || this.inspected(frame, 'slot-' + start.slot, start))
        this.visited.add(start.slot);
    }
    const dog = frame.units.find(u => u.kind === 'attack_dog');
    const from = dog?.position ?? home;
    const unexplored = starts
      .filter(s => !this.visited.has(s.slot))
      .sort((a, b) => distance(from, a) - distance(from, b))[0];
    const towers = sites.flatMap(b => towerOf(b) ?? []);
    const fighters = frame.units.filter(
      u => u.kind !== 'attack_dog' && (u.health?.current ?? 1) > 0 && !frame.manualUnits?.includes(u.id),
    );
    const noProduction = !sites.some(b => b.constructionYard || production.has(b.typeId ?? ''));
    const closing = finished || (noProduction && !!this.base);
    const nearby = sites.some(b => fighters.some(u => distance(u.position, b.position) <= rush.defenseRadius));
    const monitor =
      fighters.length > 0 && (finished || (nearby && noProduction)) && (towers.length > 0 || sites.some(b => b.health));
    const score = (b: Building) => {
      const front =
        fighters.reduce<Point | undefined>(
          (best, u) => (!best || distance(u.position, b.position) < distance(best, b.position) ? u.position : best),
          undefined,
        ) ?? home;
      const finish = b.health && b.health.current <= b.health.max * 0.25 ? 2.5 : 0;
      const keep = this.focus && siteKey(this.focus) === siteKey(b) ? 0.35 : 0;
      // Supply can be the only way to break a ring of defenses. Prefer it even under cover.
      const priority = noProduction && towers.length && power.has(b.typeId ?? '') ? -4 : rank(b, towers, front);
      return priority + Math.min(1.5, distance(front, b.position) / 800) - finish - keep;
    };
    const ranked = sites
      .map(b => ({ b, score: score(b) }))
      .sort((a, b) => a.score - b.score)
      .map(row => row.b);
    const { target, cleanup } = this.select(frame, ranked, monitor, closing);
    if (target) {
      const likelyBase = starts.find(s => distance(s, target.position) < 500);
      return {
        destination: target.position,
        building: target,
        towers,
        cleanup,
        scout: this.base ?? likelyBase ?? unexplored ?? target.position,
      };
    }
    if (unexplored) return { destination: unexplored, towers, scout: unexplored };

    // Search the last base perimeter and expansion sites after losing sight of all structures.
    const center = this.base;
    const search: Point[] = center
      ? [
          [300, 0],
          [0, 300],
          [-300, 0],
          [0, -300],
        ].map(([x, y]) => ({ x: center.x + x, y: center.y + y }))
      : [];
    for (const ore of frame.terrain?.landmarks?.oreNodes ?? []) {
      if (distance(ore, home) > rush.defenseRadius) search.push(ore);
    }
    const reachable = search.filter(p => validDestination(frame, p) && terrainAt(frame, p).surface !== 'water');
    if (reachable.length && this.inspected(frame, 'sweep', reachable[this.sweep % reachable.length])) {
      this.inspecting.delete('sweep');
      this.sweep++;
    }
    const destination = this.lastContact ?? (reachable.length ? reachable[this.sweep % reachable.length] : undefined);
    return { destination, towers, scout: destination };
  }

  // Receiving a move confirmation does not mean that the building is actually taking damage.
  private select(frame: Snapshot, ranked: Building[], monitor: boolean, closing: boolean) {
    const now = frame.capturedAt;
    const previous = this.focus;
    const current = previous && ranked.find(b => siteKey(b) === siteKey(previous));
    const hit = current?.health && previous?.health && current.health.current < previous.health.current;
    if (!current || !monitor || hit) {
      this.quietSince = now;
      this.deferred.clear();
      if (!current || !monitor) this.committed = this.combined = false;
    }
    const quiet = now - (this.quietSince ??= now);
    const wait = rush.cleanup.waitMs * (closing ? 1 : 2);
    if (current && monitor && quiet >= wait) this.committed = true;
    if (this.committed && quiet >= wait + rush.cleanup.retryMs) this.combined = true;
    // Keep the current firing position while damage is observed. A blocked site goes to
    // the back of the list, never out of memory, so even the last tower is revisited.
    const rotate = current && ranked.length > 1 && quiet >= wait + rush.cleanup.rotateMs;
    if (rotate) {
      this.deferred.add(siteKey(current));
      if (ranked.every(b => this.deferred.has(siteKey(b)))) {
        this.deferred.clear();
        this.deferred.add(siteKey(current));
      }
    }
    const target =
      current && !rotate && (hit || this.committed)
        ? current
        : (ranked.find(b => !this.deferred.has(siteKey(b))) ?? ranked[0]);
    if (target !== current) {
      this.quietSince = now;
      this.committed = this.combined = false;
    }
    this.focus = target;
    const cleanup =
      target && this.committed
        ? { target, combined: this.combined, attempt: Math.max(0, Math.floor((quiet - wait) / rush.cleanup.retryMs)) }
        : undefined;
    return { target, cleanup };
  }
}
