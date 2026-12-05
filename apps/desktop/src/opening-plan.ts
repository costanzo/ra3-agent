export const openingSteps = [
  { kind: 'power_plant', name: '盟军发电厂' },
  { kind: 'barracks', name: '新兵训练营' },
  { kind: 'refinery', name: '盟军矿石精炼厂' },
] as const;

export type OpeningKind = (typeof openingSteps)[number]['kind'];
export type WorldPoint = Readonly<{ x: number; y: number; z: number }>;

export interface OpeningPlan {
  yardId: string;
  locations: Readonly<Record<OpeningKind, WorldPoint>>;
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

function coordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 65536;
}

export function parseOpeningPlan(value: unknown): OpeningPlan | undefined {
  const plan = record(value);
  if (!plan || typeof plan.yardId !== 'string' || !plan.yardId.length) return;
  const existing = record(plan.locations);
  if (!existing) return;
  const locations = new Map<OpeningKind, WorldPoint>();
  for (const { kind } of openingSteps) {
    const point = record(existing[kind]);
    if (!point || !coordinate(point.x) || !coordinate(point.y) || !coordinate(point.z)) return;
    const { x, y, z } = point;
    if ([...locations.values()].some(location => location.x === x && location.y === y)) return;
    locations.set(kind, { x, y, z });
  }
  const power_plant = locations.get('power_plant');
  const barracks = locations.get('barracks');
  const refinery = locations.get('refinery');
  if (power_plant && barracks && refinery) return { yardId: plan.yardId, locations: { power_plant, barracks, refinery } };
}
