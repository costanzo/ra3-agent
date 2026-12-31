import type { Health } from '../../../framework/sdk/src';

export const lowHealthRatio = 0.3;

// Only the displayed percentage is rounded. Keep 0% reserved for destroyed objects.
export function mapHealth(hp: Health | null | undefined): { healthPercent: number; lowHealth?: true } | undefined {
  if (!hp || !Number.isFinite(hp.current) || !Number.isFinite(hp.max) || hp.max <= 0) return;
  return {
    healthPercent: Math.min(100, Math.max(hp.current > 0 ? 1 : 0, Math.round((100 * hp.current) / hp.max))),
    lowHealth: hp.current > 0 && hp.current / hp.max <= lowHealthRatio ? true : undefined,
  };
}
