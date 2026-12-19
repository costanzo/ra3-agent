import type { ScoutPolicy } from '../../core/contracts';
import { withinRadius } from '../../core/spatial';

const STEP = 100;
const CONTACT_RADIUS = 300;
const WITHDRAW_HEALTH_RATIO = 0.4;

export const scoutPolicy: ScoutPolicy = {
  maxDistanceFromStart: 300,
  select(world, reserved) {
    const candidates = [...(world.dedicatedScouts?.values() ?? []), ...world.soldiers.values()];
    return candidates.find(
      unit => !reserved.has(unit.id) && (!unit.health || unit.health.current > unit.health.max * WITHDRAW_HEALTH_RATIO),
    )?.id;
  },
  waypoints({ x, y }) {
    return [
      { x: x + STEP, y },
      { x: x + STEP, y: y + STEP },
      { x, y: y + STEP },
    ];
  },
  withdraw(unit, world, intel) {
    const contact = intel
      ? intel.visibleNear(unit.position, CONTACT_RADIUS).length > 0
      : world.visibleEnemies.some(enemy => withinRadius(enemy.position, unit.position, CONTACT_RADIUS));
    if (contact) return 'enemy_contact';
    if (unit.health && unit.health.current <= unit.health.max * WITHDRAW_HEALTH_RATIO) return 'low_health';
    return null;
  },
};
