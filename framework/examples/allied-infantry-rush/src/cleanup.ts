import {
  arrivalRadius,
  propose,
  unitActionReason,
  type CommandResult,
  type PathManager,
  type Point,
  type Snapshot,
  type Unit,
  type UnitAction,
} from '@ra3-agent/sdk';
import { distance, rush } from './config';
import { clearance, clearRetreat, ground, maneuver, obstructed, occupied, polar, underway } from './movement';
import type { Tower } from './towers';
import { primaryRange, type Weapons } from './weapons';

type Objective = { target: Snapshot['buildings'][number]; attempt: number };
type Approach = { site: Point; attempt: number; point: Point };

export class Cleanup {
  private readonly approaches = new Map<string, Approach>();
  private readonly assigned: Point[] = [];
  private readonly blocked = new Map<string, { target: Point; until: number }[]>();
  private now = 0;

  feedback({ action, reason, status }: CommandResult) {
    if (action.type !== 'move' || !action.target || (reason !== 'observation_timeout' && status !== 'rejected')) return;
    const recent = this.blocked.get(action.unitId) ?? [];
    recent.push({ target: action.target, until: this.now + rush.cleanup.blockedMs });
    this.blocked.set(action.unitId, recent);
  }

  observe(frame: Snapshot, active: boolean) {
    this.now = frame.capturedAt;
    this.assigned.length = 0;
    if (!active) this.approaches.clear();
    for (const [id, points] of this.blocked) {
      const recent = points.filter(p => p.until > this.now);
      if (recent.length) this.blocked.set(id, recent);
      else this.blocked.delete(id);
    }
  }

  blockedPoint(id: string, p: Point) {
    return this.blocked.get(id)?.some(b => distance(b.target, p) <= arrivalRadius);
  }

  // Only the assigned firing approach can enter a guarded area. Keep vehicle clearance
  // and prefer routes crossing fewer defenses, then the shortest stretch under fire.
  private approach(frame: Snapshot, u: Unit, site: Point, radius: number, towers: Tower[], shift: boolean) {
    const from = u.position,
      angle = Math.atan2(from.y - site.y, from.x - site.x);
    const options: { p: Point; cost: number }[] = [];
    for (let i = 0; i < 24; i++) {
      const p = polar(site, angle + (i * Math.PI) / 12, radius);
      if (
        distance(from, p) <= (shift ? 65 : arrivalRadius) ||
        !ground(frame, p) ||
        occupied(frame, p) ||
        obstructed(u, p) ||
        this.blockedPoint(u.id, p) ||
        !clearRetreat(frame.enemies, from, p)
      )
        continue;
      let cost = distance(from, p);
      // Avoid sending the whole formation to exactly the same landing point.
      if (this.assigned.some(q => distance(p, q) <= arrivalRadius)) cost += 400;
      for (const t of towers) {
        const d = clearance(from, p, t.position);
        if (d < t.radius) cost += 1000 + (t.radius - d) * 2;
        if (d < 75) cost += 5000;
      }
      options.push({ p, cost });
    }
    return options.sort((a, b) => a.cost - b.cost)[0]?.p;
  }

  order(
    frame: Snapshot,
    path: PathManager,
    u: Unit,
    objective: Objective,
    towers: Tower[],
    weapons: Weapons,
    refused: ReadonlySet<string>,
  ) {
    if (u.kind === 'attack_dog') return;
    const { target, attempt } = objective;
    const site = target.position;
    const radius = rush.firingDistance[u.kind];
    const visible = frame.buildings.includes(target);
    const lock = visible && weapons.canLock(frame, u, target);
    const near = lock || distance(u.position, site) <= primaryRange(u);
    let approach = this.approaches.get(u.id);
    if (
      approach &&
      (distance(approach.site, site) > 1 ||
        approach.attempt !== attempt ||
        obstructed(u, approach.point) ||
        this.blockedPoint(u.id, approach.point))
    ) {
      this.approaches.delete(u.id);
      approach = undefined;
    }
    // A full firing window without damage calls for one change of angle, not a move every tick.
    if (!approach && (!near || attempt > 0)) {
      const point = this.approach(frame, u, site, radius, towers, near);
      if (point) {
        approach = { site, attempt, point };
        this.approaches.set(u.id, approach);
      }
    }
    const old = underway(u);
    if (approach) this.assigned.push(approach.point);
    let action: UnitAction | undefined;
    if (approach && distance(u.position, approach.point) > arrivalRadius) {
      if (old && distance(old, approach.point) <= arrivalRadius) return;
      action = maneuver(frame, path, u, approach.point, p => clearRetreat(frame.enemies, u.position, p));
      if (!action) this.approaches.delete(u.id);
    } else if (near) {
      action = weapons.order(frame, u, lock);
      if (!action && visible && (u.kind === 'javelin' || !u.alternateMode)) action = weapons.attack(frame, u, target);
      if (!action && u.stance && u.stance !== 'aggressive' && !refused.has(u.id + '/aggressive')) {
        action = { type: 'set_stance', unitId: u.id, stance: 'aggressive' };
      }
    } else this.approaches.delete(u.id);
    if (action && !unitActionReason(frame, action)) {
      // A stuck unit must give other shooters a turn in the shared command lane.
      const priority = action.type !== 'move' ? 85 : this.blocked.has(u.id) ? 50 : 72;
      return propose(frame, 'cleanup', action, { source: 'cleanup/' + u.kind, priority });
    }
  }
}
