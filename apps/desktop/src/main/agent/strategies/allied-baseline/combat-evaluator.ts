import type { Health, Soldier, WorldView } from '../../core/contracts';

const THREAT_RADIUS = 350;
const LOW_HEALTH = 0.30;

export type CombatEvaluator = (
  soldiers: readonly Soldier[], enemies: WorldView['visibleEnemies'],
) => 'no_threat' | 'hold' | 'outmatched' | 'low_health';

function condition(health?: Health): number {
  return health ? Math.max(0, Math.min(1, health.current / health.max)) : 0.75;
}

export const assessCombat: CombatEvaluator = (soldiers, enemies) => {
  const nearby = enemies.filter(({ position }) => soldiers.some(unit => (
    Math.hypot(position.x - unit.position.x, position.y - unit.position.y) <= THREAT_RADIUS
  )));
  if (nearby.length === 0) return 'no_threat';
  if (soldiers.some(unit => condition(unit.health) <= LOW_HEALTH)) return 'low_health';
  const friendlyStrength = soldiers.reduce((strength, unit) => strength + condition(unit.health), 0);
  const enemyStrength = nearby.reduce((strength, unit) => strength + condition(unit.health), 0);
  return enemyStrength >= friendlyStrength ? 'outmatched' : 'hold';
};
