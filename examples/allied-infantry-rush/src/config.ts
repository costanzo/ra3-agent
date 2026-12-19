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
  // Estimates in world units, not engine readings of crush level or weapon range.
  dodge: { lookAheadMs: 1600, maxSampleMs: 650, maxDistance: 240, halfWidth: 65, step: 125, holdMs: 950 },
  tower: { radius: 320, heavyRadius: 420, buffer: 75, minGunners: 3, minHealth: 0.55 },
  cleanup: { waitMs: 6000, retryMs: 6000, rotateMs: 18000, blockedMs: 15000 },
  underFire: { siteRadius: 240, quietMs: 2600, returnFireMs: 1200, minHealth: 0.45, fallBack: 145 },
  shieldMs: 2200,
  shieldRecoveryMs: 3500,
  maxSeparation: 350,
  inspectRadius: 200,
  inspectMs: 1000,
} as const;

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
