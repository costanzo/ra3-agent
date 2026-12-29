import { terrainAt, validDestination, type Point, type Snapshot } from '@ra3-agent/sdk';
import { distance } from '../../allied-infantry-rush/src/config';

const p = (x: number, y: number): Point => ({ x, y });
const west = p(1390, 1588),
  east = p(3981, 2188);
// Pass north-east of the neutral tower (2638,1896) in either direction.
const ridge = [p(2580, 2310), p(2850, 2100), p(3030, 1830)];
export const routes = [
  {
    name: '左侧 · 南海',
    home: west,
    enemy: east,
    land: [p(1830, 2010), p(2070, 2310), ...ridge, p(3090, 1590)],
    foot: p(3510, 1770),
    sea: [p(1080, 1320), p(1080, 1110), p(1080, 510), p(4320, 510), p(4320, 1170), p(4320, 1410)],
    mine: p(4029, 1762),
    stand: p(4170, 1740),
    middle: p(2650, 850),
    post: p(1570, 1138),
    dock: p(1570, 838),
  },
  {
    name: '右侧 · 北海',
    home: east,
    enemy: west,
    land: [p(3450, 1800), p(3210, 1560), ...ridge.slice().reverse(), p(2190, 2250)],
    foot: p(1860, 2070),
    sea: [p(3840, 2580), p(3840, 2850), p(3840, 3300), p(1170, 3300), p(1170, 2670), p(1170, 2400)],
    mine: p(1229, 1974),
    stand: p(1200, 2100),
    middle: p(2714, 2865),
    post: p(3561, 2608),
    dock: p(3561, 2908),
  },
];
export type Route = (typeof routes)[number];

export function base(frame: Snapshot) {
  return (
    frame.yards.find(y => y.position)?.position ??
    frame.buildings.find(b => b.ownership === 'local' && b.constructionYard)?.position ??
    frame.deployment?.[0]?.position
  );
}

export class Island {
  private spawn?: Route;
  identify(frame: Snapshot) {
    const t = frame.terrain;
    if (t?.name !== 'map_mp_2_rao1' || t.width !== 5300 || t.height !== 3800) return;
    if (this.spawn) return this.spawn;
    const origin = base(frame);
    if (!origin) return;
    const candidates = routes.filter(r => distance(origin, r.home) < 250);
    if (candidates.length !== 1) return;
    const starts = t.landmarks?.starts;
    if (starts?.length && starts.filter(s => distance(origin, s) < 250).length !== 1) return;
    return (this.spawn = candidates[0]);
  }
}

export function passage(f: Snapshot, from: Point, to: Point, mode: 'water' | 'shore' | 'land') {
  const level = f.terrain?.waterHeight;
  if (level == null) return false;
  const length = distance(from, to),
    samples = Math.max(1, Math.ceil(length / 15));
  let prev: number | undefined;
  for (let i = 0; i <= samples; i++) {
    const pos = p(from.x + ((to.x - from.x) * i) / samples, from.y + ((to.y - from.y) * i) / samples);
    const { surface, z, passability } = terrainAt(f, pos);
    if (z === undefined || passability === 'blocked' || (mode !== 'shore' && surface !== mode)) return false;
    const height = Math.max(level, z);
    if (prev !== undefined && Math.abs(height - prev) > (0.65 * length) / samples) return false;
    prev = height;
  }
  return true;
}

// Try parallel ramps on the same coastline. Never skip a corner because a ramp is missing.
export function crossing(f: Snapshot, r: Route, blocked: Point[]) {
  const options = [0, 60, -60, 120, -120];
  function ramp(land: number, water: number, turn: number) {
    for (const dx of options) {
      const points = [land, water, turn].map(i => p(r.sea[i].x + dx, r.sea[i].y));
      const [a, b, c] = points;
      if (blocked.some(pos => points.some(q => distance(q, pos) < 50))) continue;
      if (f.buildings.some(s => distance(s.position, a) < 95 || distance(s.position, b) < 95)) continue;
      if (terrainAt(f, a).surface === 'land' && passage(f, a, b, 'shore') && passage(f, b, c, 'water')) return points;
    }
  }
  const depart = ramp(0, 1, 2),
    arrive = ramp(5, 4, 3);
  if (depart && arrive && passage(f, depart[2], arrive[2], 'water')) return [...depart, ...arrive.reverse()];
}

export function remaining(from: Point, path: Point[]) {
  return path.reduce((sum, point, i) => sum + distance(i ? path[i - 1] : from, point), 0);
}

// Only successive observations of a moving member contribute to the ETA.
export class Pace {
  private last = new Map<string, { position: Point; time: number; speed?: number }>();
  sample(f: Snapshot, units: { id: string; position: Point }[]) {
    for (const { id, position } of units) {
      const old = this.last.get(id);
      const dt = old && f.capturedAt - old.time;
      let speed = old?.speed;
      if (old && dt && dt > 0 && dt <= 2000) {
        const rate = (distance(old.position, position) * 1000) / dt;
        if (rate >= 8 && rate < 300) speed = speed ? speed * 0.7 + rate * 0.3 : rate;
      }
      this.last.set(id, { position, time: f.capturedAt, speed });
    }
    if (f.roster?.self.unitsComplete)
      for (const id of this.last.keys()) if (!units.some(u => u.id === id)) this.last.delete(id);
  }
  seconds(id: string, length: number, fallback: number) {
    return length / (this.last.get(id)?.speed ?? fallback);
  }
}

export function dry(f: Snapshot, point: Point) {
  return validDestination(f, point) && terrainAt(f, point).surface !== 'water';
}
