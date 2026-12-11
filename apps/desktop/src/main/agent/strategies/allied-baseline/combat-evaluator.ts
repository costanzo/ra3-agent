import type { Soldier, WorldView } from '../../core/contracts';
import { assessLocalCombat } from '../../core/managers/combat-manager';
import { withinRadius } from '../../core/spatial';

export const combatThresholds = { threatRadius: 350, lowHealthRatio: 0.30 };
export type CombatEvaluator = (
  soldiers: readonly Soldier[], enemies: WorldView['visibleEnemies'],
) => 'no_threat' | 'hold' | 'outmatched' | 'low_health';

export const assessCombat: CombatEvaluator = (soldiers, enemies) => {
  const nearby = enemies.filter(({ position }) => soldiers.some(unit => (
    withinRadius(position, unit.position, combatThresholds.threatRadius)
  )));
  return assessLocalCombat(soldiers, nearby, combatThresholds.lowHealthRatio);
};
