import type { ScoutPolicy } from '../../core/contracts';

const STEP = 100;
const CONTACT_RADIUS = 300;
const WITHDRAW_HEALTH_RATIO = 0.4;

export const scoutPolicy: ScoutPolicy = {
  maxDistanceFromStart: 300,
  select(world, reserved) {
    const candidates = [...(world.dedicatedScouts?.values() ?? []), ...world.soldiers.values()];
    return candidates.find(unit => !reserved.has(unit.id)
      && (!unit.health || unit.health.current > unit.health.max * WITHDRAW_HEALTH_RATIO))?.id;
  },
  waypoints({ x, y }) {
    return [{ x: x + STEP, y }, { x: x + STEP, y: y + STEP }, { x, y: y + STEP }];
  },
  withdraw(unit, world) {
    if (world.visibleEnemies.some(enemy => (
      Math.hypot(enemy.position.x - unit.position.x, enemy.position.y - unit.position.y) <= CONTACT_RADIUS
    ))) return 'enemy_contact';
    if (unit.health && unit.health.current <= unit.health.max * WITHDRAW_HEALTH_RATIO) return 'low_health';
    return null;
  },
};
