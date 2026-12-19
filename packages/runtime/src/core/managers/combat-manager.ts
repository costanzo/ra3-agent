import type { AgentManager, Health, Soldier, VisibleEnemy } from '../contracts';
import type { IntelManager } from './intel-manager';

interface CombatThresholds {
  readonly threatRadius: number;
  readonly lowHealthRatio: number;
}

type CombatAssessment = 'no_threat' | 'hold' | 'outmatched' | 'low_health';

function healthRatio(health?: Health): number {
  return health ? Math.max(0, Math.min(1, health.current / health.max)) : 0.75;
}

export function assessLocalCombat(
  soldiers: readonly Soldier[],
  nearby: readonly VisibleEnemy[],
  lowHealthRatio: number,
): CombatAssessment {
  if (!nearby.length) return 'no_threat';
  if (soldiers.some(unit => healthRatio(unit.health) <= lowHealthRatio)) return 'low_health';
  const friendlyStrength = soldiers.reduce((strength, unit) => strength + healthRatio(unit.health), 0);
  const enemyStrength = nearby.reduce((strength, unit) => strength + healthRatio(unit.health), 0);
  return enemyStrength >= friendlyStrength ? 'outmatched' : 'hold';
}

export class CombatManager implements AgentManager {
  readonly id = 'combat';

  constructor(private readonly intel: IntelManager) {}

  assess(soldiers: readonly Soldier[], { threatRadius, lowHealthRatio }: CombatThresholds): CombatAssessment {
    const nearby = this.intel.visibleNearAny(
      soldiers.map(unit => unit.position),
      threatRadius,
    );
    return assessLocalCombat(soldiers, nearby, lowHealthRatio);
  }
}
