import type { Point } from '@ra3-agent/sdk';

export const rush = {
  barracks: 2,
  waves: 4,
  wave: { peacekeeper: 5, javelin: 4 },
  defenseRadius: 650,
  rallyRadius: 450,
  contactRadius: 420,
  // World-space approach distances, tuned independently of the demo attack limits.
  firingDistance: { peacekeeper: 110, javelin: 180 },
  shieldMs: 2200,
  shieldRecoveryMs: 3500,
  maxSeparation: 350,
  inspectRadius: 200,
  inspectMs: 1000,
} as const;

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
