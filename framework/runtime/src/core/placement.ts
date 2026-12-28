import type { Location } from '../../../sdk/src';

export function validWorldPoint(value: { x?: unknown; y?: unknown; z?: unknown }): value is Location {
  return [value.x, value.y, value.z].every(
    coordinate => typeof coordinate === 'number' && Number.isFinite(coordinate) && Math.abs(coordinate) <= 65536,
  );
}
