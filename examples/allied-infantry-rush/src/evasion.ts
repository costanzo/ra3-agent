import { arrivalRadius, propose, type Action, type PathManager, type Point, type Snapshot, type Unit } from '@ra3-agent/sdk';
import { distance, rush } from './config';
import { clearance, maneuver, moveEnd, polar, underway } from './movement';
import { safeRoute, type Tower } from './towers';

const { dodge } = rush;
type Track = { from: Point; end: Point };
type Escape = { target: Point; until: number };

function threat(u: Unit, track: Track, travel: Point) {
  const { from, end } = track;
  const dx = end.x - from.x, dy = end.y - from.y;
  const x = u.position.x - from.x, y = u.position.y - from.y;
  const d = Math.hypot(x, y);
  if (d > dodge.maxDistance) return;
  // Relative motion catches a soldier marching into a crossing vehicle's path.
  const relative = { x: end.x - travel.x, y: end.y - travel.y };
  const along = x * (dx - travel.x) + y * (dy - travel.y);
  // Close contact also covers an unidentified vehicle or the first sample after fog.
  if (d > dodge.halfWidth && (along <= 0 || clearance(from, relative, u.position) > dodge.halfWidth)) return;
  if (along < 0 && d > arrivalRadius) return;
  const side = dx * y - dy * x >= 0 ? 1 : -1;
  const angle = dx || dy ? Math.atan2(dy, dx) + side * Math.PI / 2 : Math.atan2(y, x);
  return { angle, time: Math.max(0, d - dodge.halfWidth) / Math.max(1, distance(from, relative)) };
}

function travel(u: Unit, previous: Point | undefined, elapsed: number) {
  const goal = underway(u);
  if (!goal || !previous || elapsed <= 0 || elapsed > dodge.maxSampleMs) return { x: 0, y: 0 };
  const delta = distance(previous, u.position);
  if (delta < 1 || delta / elapsed > 0.3) return { x: 0, y: 0 };
  const scale = Math.min(120, distance(u.position, goal), delta * dodge.lookAheadMs / elapsed) / delta;
  return { x: (u.position.x - previous.x) * scale, y: (u.position.y - previous.y) * scale };
}

export class Evasion {
  private last = new Map<string, Point>();
  private positions = new Map<string, Point>();
  private time = 0;
  private readonly escapes = new Map<string, Escape>();

  private tracks(frame: Snapshot) {
    const next = new Map<string, Point>();
    const elapsed = frame.capturedAt - this.time;
    const tracks: Track[] = [];
    for (const e of frame.enemies) {
      if (e.targetKind !== 'vehicle' || (e.health?.current ?? 1) <= 0) continue;
      const from = e.position;
      const key = e.playerId + '/' + e.id;
      const old = e.id ? this.last.get(key) : undefined;
      if (e.id) next.set(key, from);
      let end = from;
      if (old && elapsed > 0 && elapsed <= dodge.maxSampleMs) {
        const speed = distance(old, from) / elapsed;
        // Ignore coordinate jitter and discontinuities between samples.
        if (speed >= 0.01 && speed <= 0.5) {
          end = polar(from, Math.atan2(from.y - old.y, from.x - old.x),
            Math.min(dodge.maxDistance, speed * dodge.lookAheadMs));
        }
      }
      tracks.push({ from, end });
    }
    this.last = next;
    this.time = frame.capturedAt;
    return tracks;
  }

  step(frame: Snapshot, path: PathManager, live: Unit[], towers: Tower[]) {
    const elapsed = frame.capturedAt - this.time;
    const tracks = this.tracks(frame);
    // An empty entry protects a dodge in progress from being overwritten by normal orders.
    const moves = new Map<string, Action | undefined>();
    const risks = [];
    for (const u of live) {
      if (!u.available) continue;
      const projected = travel(u, this.positions.get(u.id), elapsed);
      const risk = tracks.flatMap(t => threat(u, t, projected) ?? []).sort((a, b) => a.time - b.time)[0];
      const safe = (p: Point) => safeRoute(u.position, p, towers) &&
        tracks.every(t => clearance(t.from, t.end, p) > dodge.halfWidth &&
          clearance(u.position, p, t.from) >= Math.min(arrivalRadius, distance(u.position, t.from)) - 0.01);
      const last = this.escapes.get(u.id), current = underway(u);
      if (last && last.until > frame.capturedAt && current && distance(current, last.target) <= arrivalRadius
        && safe(current)) {
        moves.set(u.id, undefined);
        continue;
      }
      if (!risk) { this.escapes.delete(u.id); continue; }
      risks.push({ u, risk, safe });
    }
    for (const { u, risk, safe } of risks.sort((a, b) => a.risk.time - b.risk.time)) {
      // Try the nearer shoulder, then the other side or a diagonal if land or a tower blocks it.
      for (const offset of [0, Math.PI, 0.65, -0.65, Math.PI + 0.65, Math.PI - 0.65, Math.PI / 2, -Math.PI / 2]) {
        const p = polar(u.position, risk.angle + offset, dodge.step);
        const move = maneuver(frame, path, u, p, safe);
        const target = moveEnd(u.position, move);
        if (!move || !target) continue;
        moves.set(u.id, propose(frame, 'dodge', move, { priority: 100, ttlMs: 400 }));
        this.escapes.set(u.id, { target, until: frame.capturedAt + dodge.holdMs });
        break;
      }
    }
    this.positions = new Map(live.map(u => [u.id, u.position]));
    return moves;
  }
}
