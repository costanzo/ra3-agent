import type { ConstructionKind, OpeningPlan, OpeningStep, WorldPoint } from './main/agent/core/contracts';
export type { OpeningPlan } from './main/agent/core/contracts';

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

function coordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 65536;
}

export function parseOpeningPlan(value: unknown, steps: readonly OpeningStep[]): OpeningPlan | undefined {
  const plan = record(value);
  if (!steps.length || !plan || typeof plan.yardId !== 'string' || !plan.yardId.length) return;
  const existing = record(plan.locations);
  if (!existing) return;
  const locations: Partial<Record<ConstructionKind, WorldPoint>> = {};
  for (const { kind } of steps) {
    const point = record(existing[kind]);
    if (!point || !coordinate(point.x) || !coordinate(point.y) || !coordinate(point.z)) return;
    const { x, y, z } = point;
    if (Object.values(locations).some(location => location.x === x && location.y === y)) return;
    locations[kind] = { x, y, z };
  }
  return { yardId: plan.yardId, locations };
}
