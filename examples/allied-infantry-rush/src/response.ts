import { arrivalRadius, attackReason, type PathManager, type Point, type Snapshot, type Unit, type UnitAction } from '@ra3-agent/sdk';
import { distance, rush } from './config';
import { clearRetreat, maneuver, moveEnd, polar, underway } from './movement';
import { safeRoute, type Tower } from './towers';
import type { UnderFire, Weapons } from './weapons';

type Enemy = Snapshot['enemies'][number];

// Native snapshots identify neither the shooter nor our current attack target.
// Break the building order with a real move, then let the game reacquire nearby infantry.
export function respond(frame: Snapshot, path: PathManager, u: Unit, fight: UnderFire, enemies: readonly Enemy[],
  towers: Tower[], weapons: Weapons, refused: ReadonlySet<string>): UnitAction | undefined {
  const from = u.position, range = rush.firingDistance.peacekeeper + 15;
  const contacts = enemies.filter(e => distance(from, e.position) <= rush.contactRadius)
    .sort((a, b) => distance(from, a.position) - distance(from, b.position));
  const nearest = contacts[0];
  const infantry = contacts.find(e => e.targetKind === 'infantry');
  const healthy = !u.health || u.health.current >= rush.underFire.minHealth * u.health.max;
  const pressed = fight.lastHit - fight.since >= rush.underFire.returnFireMs;
  const fightBack = healthy && !pressed && infantry && !contacts.some(e =>
    e.targetKind === 'vehicle' && distance(from, e.position) <= rush.firingDistance.javelin);
  if (fightBack && frame.capabilities.directAttack && infantry.id && infantry.playerId !== undefined
    && !attackReason(u, infantry)) {
    if (!u.alternateMode) return { type: 'attack', unitId: u.id, playerId: infantry.playerId, targetId: infantry.id };
    const lower = weapons.order(frame, u, false, true);
    if (lower) return lower;
  }

  const counter = !!fightBack && distance(from, infantry.position) <= range;
  const prior = fight.move, old = underway(u);
  const moving = prior && old && distance(old, prior.target) <= arrivalRadius
    && safeRoute(from, old, towers) && clearRetreat(contacts, from, old);
  const arrived = prior && distance(from, prior.target) <= arrivalRadius;
  // Do not replace a retreat every frame or immediately walk back to the building.
  // Renew it on a fresh hit after arrival, or break off a counterattack under sustained fire.
  const protectedMove = prior && (!prior.counter || counter) && (moving || arrived && (prior.counter || fight.lastHit <= prior.at));
  if (!protectedMove) {
    for (const firing of counter ? [true, false] : [false]) {
      const danger = firing ? fight.site : nearest?.position ?? fight.site;
      const angle = Math.atan2(from.y - danger.y, from.x - danger.x);
      const safe = (p: Point) => {
        if (!safeRoute(from, p, towers) || distance(p, fight.site) <= distance(from, fight.site)) return false;
        if (!clearRetreat(contacts, from, p)) return false;
        if (!firing || !infantry) return !nearest || distance(p, danger) > distance(from, danger);
        const d = distance(p, infantry.position);
        return d >= 65 && d <= range && d < distance(p, fight.site);
      };
      for (const offset of [0, 0.6, -0.6, 1.1, -1.1, Math.PI / 2, -Math.PI / 2]) {
        const p = polar(from, angle + offset, firing ? 80 : rush.underFire.fallBack);
        const move = maneuver(frame, path, u, p, safe);
        const target = moveEnd(from, move);
        if (!move || !target) continue;
        fight.move = { target, at: fight.lastHit, counter: firing };
        return move;
      }
    }
  }
  const mode = weapons.order(frame, u, false, !!(counter && prior?.counter));
  if (mode) return mode;
  if (u.stance && u.stance !== 'hold_ground' && !refused.has(u.id + '/hold_ground')) {
    return { type: 'set_stance', unitId: u.id, stance: 'hold_ground' };
  }
}
