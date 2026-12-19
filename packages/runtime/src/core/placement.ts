import type { WorldPoint } from './contracts';

export function validWorldPoint(value: { x?: unknown; y?: unknown; z?: unknown }): value is WorldPoint {
  return [value.x, value.y, value.z].every(
    coordinate => typeof coordinate === 'number' && Number.isFinite(coordinate) && Math.abs(coordinate) <= 65536,
  );
}
