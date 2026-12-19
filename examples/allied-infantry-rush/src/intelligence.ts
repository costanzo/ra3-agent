import { resourceView, terrainAt, validDestination, type Point, type Snapshot } from '@ra3-agent/sdk';
import { distance, rush } from './config';

type Building = Snapshot['buildings'][number];

// Visible template IDs from the Steam 1.12 building catalog. Unknown buildings remain objectives.
const defenses = new Set(['0x89AE48EA', '0xA459EF98', '0x2D795EEA', '0xEE3E07BD', '0x69B62705',
  '0xE980BF64', '0x4DF5F9C1', '0xFA1F6466', '0x9ED00335']);
const production = new Set(['barracks', 'war_factory', '0x04F32965', '0xA689B39A', '0x144D8BAC',
  '0x509BD329', '0x9841C73C', '0xD2F9ED39', '0x8209C058', '0x3DC8001A', '0x5B66BA3F', '0x3C9FFD45',
  '0x80D4EA1E', '0xC8AA2152', '0xC1F60C86', '0xE8B04E87', '0xD50C222E', '0x351C460D', '0x236185A4']);
const walls = new Set(['0xF8C50039', '0xBF93CE00', '0x296799CF', '0x09435832', '0xA82CF003', '0x0895CAE6']);

function rank(b: Building) {
  const type = b.typeId ?? '';
  return defenses.has(type) ? 0 : production.has(type) ? 1 : b.constructionYard ? 3 : walls.has(type) ? 4 : 2;
}

export class Intelligence {
  private readonly sites = new Map<string, Building>();
  private readonly inspecting = new Map<string, number>();
  private readonly visited = new Set<number>();
  private lastContact?: Point;
  private base?: Point;
  private sweep = 0;

  // Fog alone is not evidence that a building disappeared. Require a sustained local check.
  private inspected(frame: Snapshot, key: string, point: Point) {
    if (!frame.units.some(u => (u.health?.current ?? 1) > 0 && distance(u.position, point) <= rush.inspectRadius)) {
      this.inspecting.delete(key);
      return false;
    }
    const since = this.inspecting.get(key) ?? frame.capturedAt;
    this.inspecting.set(key, since);
    return frame.capturedAt - since >= rush.inspectMs;
  }

  update(frame: Snapshot, home: Point) {
    const visible = new Set<string>();
    for (const b of frame.buildings) {
      if (b.ownership !== 'enemy') continue;
      const key = b.playerId + '/' + (b.id ?? [b.position.x, b.position.y].join(','));
      this.inspecting.delete(key);
      if ((b.health?.current ?? 1) <= 0) { this.sites.delete(key); continue; }
      visible.add(key);
      this.sites.set(key, b);
      if (b.constructionYard) this.base = b.position;
    }
    for (const [key, site] of this.sites) {
      if (!visible.has(key) && this.inspected(frame, key, site.position)) this.sites.delete(key);
    }
    const enemy = frame.enemies.find(e => (e.health?.current ?? 1) > 0 && distance(e.position, home) > rush.defenseRadius);
    if (enemy) {
      this.lastContact = enemy.position;
      this.inspecting.delete('contact');
    }
    else if (this.lastContact && this.inspected(frame, 'contact', this.lastContact)) this.lastContact = undefined;

    const starts = (resourceView(frame).enemyStarts ?? []).map(x => x.start).filter(s => distance(s, home) > 250);
    const sites = [...this.sites.values()];
    for (const start of starts) {
      if (sites.some(b => distance(b.position, start) < 500) ||
        this.inspected(frame, 'slot-' + start.slot, start)) this.visited.add(start.slot);
    }
    const dog = frame.units.find(u => u.kind === 'attack_dog');
    const from = dog?.position ?? home;
    const unexplored = starts.filter(s => !this.visited.has(s.slot))
      .sort((a, b) => distance(from, a) - distance(from, b))[0];
    const target = sites.sort((a, b) => rank(a) - rank(b) || distance(home, a.position) - distance(home, b.position))[0];
    if (target) {
      const likelyBase = starts.find(s => distance(s, target.position) < 500);
      return { destination: target.position, building: true, scout: this.base ?? likelyBase ?? unexplored ?? target.position };
    }
    if (unexplored) return { destination: unexplored, building: false, scout: unexplored };

    // Search the last base perimeter and expansion sites after losing sight of all structures.
    const center = this.base;
    const search: Point[] = center ? [[300, 0], [0, 300], [-300, 0], [0, -300]]
      .map(([x, y]) => ({ x: center.x + x, y: center.y + y })) : [];
    for (const ore of frame.terrain?.landmarks?.oreNodes ?? []) {
      if (distance(ore, home) > rush.defenseRadius) search.push(ore);
    }
    const reachable = search.filter(p => validDestination(frame, p) && terrainAt(frame, p).surface !== 'water');
    if (reachable.length && this.inspected(frame, 'sweep', reachable[this.sweep % reachable.length])) {
      this.inspecting.delete('sweep');
      this.sweep++;
    }
    const destination = this.lastContact ?? (reachable.length ? reachable[this.sweep % reachable.length] : undefined);
    return { destination, building: false, scout: destination };
  }
}
