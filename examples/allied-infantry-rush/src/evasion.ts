import {
  arrivalRadius,
  propose,
  type Action,
  type PathManager,
  type Point,
  type Snapshot,
  type Unit,
} from '@ra3-agent/sdk';
import { distance, harvester, rush } from './config';
import { clearance, maneuver, moveEnd, polar, underway } from './movement';
import { safeRoute, type Tower } from './towers';

const { dodge, harvester: miner } = rush;
type Enemy = Snapshot['enemies'][number];
type Sample = { point: Point; at: number };
type Track = { enemy: Enemy; from: Point; end: Point; trail: Point; miner: boolean };
type Escape = { target: Point; until: number };

function laneDistance(t: Track, p: Point) {
  return Math.min(clearance(t.from, t.end, p), clearance(t.trail, t.from, p));
}

function side(a: Point, b: Point, p: Point) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

// Intersect both legs of the truck's route, allowing soldiers already inside
// the margin to move out. For disjoint segments the closest pair includes an endpoint.
function crosses(t: Track, from: Point, to: Point, margin: number) {
  const start = laneDistance(t, from),
    finish = laneDistance(t, to);
  if (finish < margin && finish <= start) return true;
  if (clearance(from, to, t.from) < Math.min(margin, distance(from, t.from)) - 0.01) return true;
  return [t.end, t.trail].some(
    end =>
      (side(from, to, t.from) * side(from, to, end) < 0 && side(t.from, end, from) * side(t.from, end, to) < 0) ||
      clearance(from, to, end) < Math.min(margin, start) - 0.01,
  );
}

function threat(u: Unit, track: Track, travel: Point) {
  const { from, end } = track;
  const limits = track.miner ? miner : dodge;
  const dx = end.x - from.x,
    dy = end.y - from.y;
  const x = u.position.x - from.x,
    y = u.position.y - from.y;
  const d = Math.hypot(x, y);
  if (d > limits.maxDistance) return;
  // Relative motion catches a soldier marching into a crossing vehicle's path.
  const relative = { x: end.x - travel.x, y: end.y - travel.y };
  const along = x * (dx - travel.x) + y * (dy - travel.y);
  // Close contact also covers an unidentified vehicle or the first sample after fog.
  const paused = track.miner && !dx && !dy && clearance(track.trail, from, u.position) <= limits.halfWidth;
  if (!paused && d > limits.halfWidth && (along <= 0 || clearance(from, relative, u.position) > limits.halfWidth))
    return;
  if (along < 0 && d > arrivalRadius && !paused) return;
  const vx = paused ? from.x - track.trail.x : dx,
    vy = paused ? from.y - track.trail.y : dy;
  const sign = vx * y - vy * x >= 0 ? 1 : -1;
  const angle = vx || vy ? Math.atan2(vy, vx) + (sign * Math.PI) / 2 : Math.atan2(y, x);
  const time = (Math.max(0, d - limits.halfWidth) * limits.lookAheadMs) / Math.max(1, distance(from, relative));
  return { angle, time, track };
}

function travel(u: Unit, previous: Point | undefined, elapsed: number, horizon: number) {
  const goal = underway(u);
  if (!goal || !previous || elapsed <= 0 || elapsed > dodge.maxSampleMs) return { x: 0, y: 0 };
  const delta = distance(previous, u.position);
  if (delta < 1 || delta / elapsed > 0.3) return { x: 0, y: 0 };
  const scale = Math.min(120, distance(u.position, goal), (delta * horizon) / elapsed) / delta;
  return { x: (u.position.x - previous.x) * scale, y: (u.position.y - previous.y) * scale };
}

export class Evasion {
  private last = new Map<string, Sample[]>();
  private miners: Track[] = [];
  private positions = new Map<string, Point>();
  private time = 0;
  private readonly escapes = new Map<string, Escape>();
  private readonly reserved: Point[] = [];

  private tracks(frame: Snapshot) {
    const next = new Map<string, Sample[]>();
    const elapsed = frame.capturedAt - this.time;
    const tracks: Track[] = [];
    for (const e of frame.enemies) {
      const mining = harvester(e);
      if ((!mining && e.targetKind !== 'vehicle') || (e.health?.current ?? 1) <= 0) continue;
      const limits = mining ? miner : dodge;
      const from = e.position;
      const key = e.playerId + '/' + e.id;
      const samples = e.id && elapsed > 0 && elapsed <= dodge.maxSampleMs ? (this.last.get(key) ?? []) : [];
      const old = samples.at(-1)?.point;
      let end = from;
      if (old) {
        const speed = distance(old, from) / elapsed;
        // Ignore coordinate jitter and discontinuities between samples.
        if (speed >= 0.01 && speed <= 0.5) {
          end = polar(
            from,
            Math.atan2(from.y - old.y, from.x - old.x),
            Math.min(limits.maxDistance, speed * limits.lookAheadMs),
          );
        } else if (speed > 0.5) samples.length = 0;
      }
      const recent = mining ? samples.filter(s => frame.capturedAt - s.at <= miner.trailMs) : [];
      const trail = recent[0]?.point ?? from;
      if (e.id) next.set(key, [...recent, { point: from, at: frame.capturedAt }]);
      tracks.push({ enemy: e, from, end, trail, miner: mining });
    }
    this.last = next;
    this.time = frame.capturedAt;
    this.miners = tracks.filter(t => t.miner);
    return tracks;
  }

  step(frame: Snapshot, path: PathManager, live: Unit[], towers: Tower[]) {
    const elapsed = frame.capturedAt - this.time;
    const tracks = this.tracks(frame);
    this.reserved.length = 0;
    // An empty entry protects a dodge in progress from being overwritten by normal orders.
    const moves = new Map<string, Action | undefined>();
    // A soldier waiting on a command can still need covering fire. Track every
    // crossing, including a second vehicle if the first is out of missile range.
    const impacts = new Map<Enemy, number>();
    const risks = [];
    for (const u of live) {
      let risk: ReturnType<typeof threat>;
      for (const t of tracks) {
        const horizon = t.miner ? miner.lookAheadMs : dodge.lookAheadMs;
        const danger = threat(u, t, travel(u, this.positions.get(u.id), elapsed, horizon));
        if (!danger) continue;
        // A parked miner's return lane warrants a dodge even without an imminent impact.
        if (u.kind !== 'attack_dog' && danger.time <= horizon && danger.time < (impacts.get(t.enemy) ?? Infinity)) {
          impacts.set(t.enemy, danger.time);
        }
        if (!risk || danger.time < risk.time) risk = danger;
      }
      if (!u.available) {
        const pending = underway(u);
        if (pending) this.reserved.push(pending);
        continue;
      }
      const safe = (p: Point) =>
        safeRoute(u.position, p, towers) &&
        tracks.every(t =>
          t.miner
            ? laneDistance(t, p) > miner.halfWidth && !crosses(t, u.position, p, miner.halfWidth)
            : laneDistance(t, p) > dodge.halfWidth &&
              clearance(u.position, p, t.from) >= Math.min(arrivalRadius, distance(u.position, t.from)) - 0.01,
        );
      const last = this.escapes.get(u.id),
        current = underway(u);
      if (
        last &&
        last.until > frame.capturedAt &&
        current &&
        distance(current, last.target) <= arrivalRadius &&
        safe(current)
      ) {
        moves.set(u.id, undefined);
        this.reserved.push(current);
        continue;
      }
      if (!risk) {
        this.escapes.delete(u.id);
        continue;
      }
      risks.push({ u, risk, safe });
    }
    for (const { u, risk, safe } of risks.sort((a, b) => a.risk.time - b.risk.time)) {
      // Assign separate exits. A tight column must not all sidestep to the same point.
      let choice: { move: Action; target: Point; cost: number } | undefined;
      for (const offset of [0, Math.PI, 0.65, -0.65, Math.PI + 0.65, Math.PI - 0.65, Math.PI / 2, -Math.PI / 2]) {
        for (const step of risk.track.miner ? [dodge.step, 175, 220] : [dodge.step]) {
          const p = polar(u.position, risk.angle + offset, step);
          const move = maneuver(frame, path, u, p, safe);
          const target = moveEnd(u.position, move);
          if (!move || !target) continue;
          const crowd = this.reserved.filter(q => distance(q, target) < 45).length;
          // Arrival can be reported 30 units early. Prefer exits which still
          // clear the lane then, and avoid stepping toward the oncoming truck.
          const short = risk.track.miner && laneDistance(risk.track, target) < miner.halfWidth + arrivalRadius;
          const toward = risk.track.miner && distance(target, risk.track.from) < distance(u.position, risk.track.from);
          const cost =
            500 * crowd +
            (short ? 300 : 0) +
            (toward ? 150 : 0) +
            step +
            (Math.cos(offset) < 0 ? 15 : 0) +
            90 * Math.abs(Math.sin(offset));
          if (!choice || cost < choice.cost) choice = { move, target, cost };
        }
      }
      if (!choice) continue;
      this.reserved.push(choice.target);
      moves.set(u.id, propose(frame, 'dodge', choice.move, { priority: 100, ttlMs: 400 }));
      this.escapes.set(u.id, {
        target: choice.target,
        until: frame.capturedAt + (risk.track.miner ? miner.holdMs : dodge.holdMs),
      });
    }
    this.positions = new Map(live.map(u => [u.id, u.position]));
    return { moves, impacts };
  }

  // A safe endpoint on the other side of a mine run can still send the whole
  // reinforcement wave through the truck. Intercept old orders as well as new ones.
  guard(frame: Snapshot, path: PathManager, u: Unit, plan: Action | undefined, towers: Tower[]) {
    if (!this.miners.length) return plan;
    const from = u.position,
      old = underway(u),
      next = moveEnd(from, plan);
    const retreat = plan?.task?.id === 'under-fire' || plan?.task?.id === 'tower-retreat';
    const hazard = (p?: Point) =>
      p &&
      this.miners.find(
        t =>
          distance(from, t.from) <= miner.maxDistance + miner.buffer &&
          crosses(t, from, p, retreat ? miner.halfWidth : miner.buffer),
      );
    const active = hazard(old),
      planned = hazard(next),
      risk = active ?? planned;
    if (!risk) return plan;
    if (plan && next && !planned) return retreat ? plan : propose(frame, 'avoid-mine-run', plan, { priority: 97 });
    if (!active && old && !retreat) return; // Keep following the safe order.
    const goal = next ?? old!,
      urgent = !!active || retreat;
    const heading = Math.atan2(risk.from.y - from.y, risk.from.x - from.x);
    const safe = (p: Point) =>
      !hazard(p) && safeRoute(from, p, towers) && this.miners.every(t => laneDistance(t, p) >= miner.buffer);
    const options = [1.2, -1.2, 1.6, -1.6, 2, -2, 2.5, -2.5, Math.PI]
      .map(a => polar(from, heading + a, 150))
      .filter(p => urgent || distance(p, goal) < distance(from, goal) || laneDistance(risk, from) < miner.buffer)
      .sort((a, b) => distance(a, goal) - distance(b, goal));
    for (const p of options) {
      const move = maneuver(frame, path, u, p, safe);
      if (move)
        return propose(frame, urgent ? 'avoid-mine-run' : 'flank-mine-run', move, { priority: urgent ? 97 : 70 });
    }
    // A tight tower exit can leave too little room for the wider detour.
    if (retreat) return plan;
  }
}
