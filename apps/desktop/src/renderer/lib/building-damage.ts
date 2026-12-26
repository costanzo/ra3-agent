// Match the map's close-scouting rule when a building leaves the active
// object list between damage samples, without a visible zero-health frame.
export const scoutRadius = 100;
export const recheckMs = 1000;
export const maxSampleGapMs = 500;
const recentDamageMs = 1000;

export type BuildingSite = { x: number; y: number; name: string; id: string; owner?: number };
type Hit = { site: BuildingSite; time: number; missingSince?: number };

export class BuildingDamageTracker<Key> {
  private readonly hits = new Map<Key, Hit>();

  reset() {
    this.hits.clear();
  }

  // Only follow buildings seen taking damage down to their last fifth.
  observe(key: Key, site: BuildingSite, now: number, before: number | null, percent: number | null) {
    if (before === null || percent === null || percent <= 0 || percent > 20 || percent > before) {
      this.hits.delete(key);
    } else if (percent < before) {
      this.hits.set(key, { site, time: now });
    }
  }

  check(now: number, visible: { has(key: Key): boolean }, clear: (site: BuildingSite) => boolean) {
    const destroyed: string[] = [];
    for (const [key, hit] of this.hits) {
      if (visible.has(key)) {
        // Measure damage age at the last sighting. The next poll may already
        // be missing the building, and replay health is rounded to whole %.
        if (hit.missingSince !== undefined || now - hit.time > recentDamageMs) this.hits.delete(key);
        continue;
      }
      hit.missingSince ??= now;
      if (!clear(hit.site)) {
        this.hits.delete(key);
      } else if (now - hit.missingSince >= recheckMs) {
        destroyed.push(hit.site.name);
        this.hits.delete(key);
      }
    }
    return destroyed;
  }
}
