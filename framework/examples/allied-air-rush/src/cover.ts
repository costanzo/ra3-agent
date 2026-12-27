import {
  attackProfile,
  propose,
  type Action,
  type PathManager,
  type Point,
  type Snapshot,
  type Unit,
} from '@ra3-agent/sdk';
import { distance } from '../../allied-infantry-rush/src/config';
import { clearRetreat, maneuver, polar, underway } from '../../allied-infantry-rush/src/movement';
import { primaryRange, type Weapons } from '../../allied-infantry-rush/src/weapons';
import { alive, armor, warrior } from './threats';

type Enemy = Snapshot['enemies'][number];

// Replacing a long approach needs a real destination outside the arrival radius.
// Keep a safe withdrawal in force rather than issuing a new move every sample.
function withdraw(frame: Snapshot, path: PathManager, u: Unit, home: Point, from: Point, step: number, spread: number) {
  const old = underway(u);
  const start = u.position;
  const gap = distance(start, from);
  if (old && distance(old, from) > gap + 15 && distance(old, home) <= distance(start, home)) return;
  const retreat = Math.atan2(start.y - from.y, start.x - from.x);
  const back = distance(start, home) < step ? retreat : Math.atan2(home.y - start.y, home.x - start.x);
  const safe = (p: Point) => distance(p, from) > gap + 15 && clearRetreat(frame.enemies, start, p, true);
  for (const angle of [back + spread, retreat + spread, back, retreat, retreat + 0.75, retreat - 0.75]) {
    const move = maneuver(frame, path, u, polar(start, angle, step), safe);
    if (move) return move;
  }
}

export class Cover {
  private readonly hold = new Map<string, { until: number; from: Point }>();
  private watching = false;

  // Stop the first scouting run on sighting the base. Keep eyes on production
  // for the arriving bombers without deliberately running into rifle range.
  scout(
    frame: Snapshot,
    path: PathManager,
    dog: Unit,
    home: Point,
    enemies: readonly Enemy[],
    escort: Unit[],
    plan?: Action,
  ) {
    if (
      !dog.available ||
      escort.some(u => distance(u.position, dog.position) < 240 && distance(home, u.position) > 700)
    )
      return plan;
    const gap = (p: Point) => distance(p, dog.position);
    const foe = enemies
      .filter(e => e.targetKind === 'infantry' || armor(e))
      .sort((a, b) => gap(a.position) - gap(b.position))[0];
    const site = frame.buildings.find(b => b.ownership === 'enemy' && gap(b.position) <= 520);
    const close = foe && gap(foe.position) <= 350;
    if (!site && !close && !this.watching) return plan;
    this.watching = true;
    const danger = close ? foe : site;
    if (danger && (close || underway(dog))) {
      const move = withdraw(frame, path, dog, home, danger.position, close ? 155 : 75, 0);
      if (move) return propose(frame, 'scout-cover', move, { priority: 91 });
    }
    if (!danger && !frame.buildings.some(b => b.ownership === 'enemy')) {
      this.watching = false;
      return plan;
    }
  }

  protect(
    frame: Snapshot,
    path: PathManager,
    u: Unit,
    home: Point,
    enemies: readonly Enemy[],
    weapons: Weapons,
    index: number,
    plan: Action | undefined,
    refused: ReadonlySet<string>,
    covering?: Point,
  ): Action | undefined {
    const nearby = enemies.filter(e => warrior(e) && distance(e.position, u.position) <= 420);
    const nearest = nearby
      .slice()
      .sort((a, b) => distance(a.position, u.position) - distance(b.position, u.position))[0];
    const gap = nearest ? distance(nearest.position, u.position) : Infinity;
    if (u.kind === 'javelin') {
      // A single distant warrior already in two rifles' range cannot interrupt a stationary siege.
      const screened =
        nearest &&
        nearby.length === 1 &&
        gap > 185 &&
        frame.units.filter(
          p =>
            p.kind === 'peacekeeper' &&
            alive(p) &&
            !frame.manualUnits?.includes(p.id) &&
            distance(p.position, nearest.position) < Math.min(attackProfile(p, nearest)?.orderRange ?? 0, gap - 55),
        ).length >= 2;
      if (screened && !underway(u) && (plan?.type === 'attack' || plan?.type === 'set_mode')) {
        this.hold.delete(u.id);
        return plan;
      }
      if (nearest) this.hold.set(u.id, { until: frame.capturedAt + 3500, from: nearest.position });
      const wait = this.hold.get(u.id);
      if (!wait || frame.capturedAt >= wait.until) {
        this.hold.delete(u.id);
        return plan;
      }
      if (
        gap > 145 &&
        plan?.type === 'attack' &&
        enemies.some(e => armor(e) && e.id === plan.targetId && e.playerId === plan.playerId)
      )
        return plan;
      const mode = weapons.order(frame, u, false);
      if (mode) return propose(frame, 'break-lock', mode, { priority: 99 });
      if ((!screened && gap < 245) || underway(u)) {
        const move = withdraw(
          frame,
          path,
          u,
          home,
          wait.from,
          Math.min(190, Math.max(80, 320 - gap)),
          ((index % 4) - 1.5) * 0.32,
        );
        if (move) return propose(frame, 'protect-javelin', move, { priority: 98 });
      }
      if (nearest && !underway(u) && u.stance && u.stance !== 'hold_ground' && !refused.has(u.id + '/hold_ground'))
        return propose(
          frame,
          'guard-rear',
          { type: 'set_stance', unitId: u.id, stance: 'hold_ground' },
          { priority: 86 },
        );
      // No siege order or new forward move during the quiet period.
      return;
    }
    if (!nearest) return plan;
    const mode = weapons.order(frame, u, false, true);
    if (mode) return propose(frame, 'lower-shield', mode, { priority: 99 });
    // Use the shared finishing order, but only among warriors in this rifle's range.
    for (const e of nearby) {
      const shot = weapons.attack(frame, u, e);
      if (shot) return propose(frame, 'intercept', shot, { priority: 99 });
    }
    const reach = primaryRange(u, nearest);
    if (gap <= reach) return;
    const old = underway(u);
    if (covering && gap > 160 && distance(covering, nearest.position) < 240) {
      if (old) {
        const move = withdraw(frame, path, u, home, nearest.position, 65, 0);
        if (move) return propose(frame, 'wait-for-air', move, { priority: 94 });
      }
      return;
    }
    const center = nearest.position;
    if (old && distance(old, center) <= reach && distance(old, u.position) < gap) return;
    const angle = Math.atan2(u.position.y - center.y, u.position.x - center.x);
    const move = maneuver(frame, path, u, polar(center, angle, 105), p => distance(p, center) < gap);
    if (move) return propose(frame, 'intercept', move, { priority: 90 });
  }
}
