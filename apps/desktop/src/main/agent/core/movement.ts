import type { Direction, Position } from './contracts';

// The Bridge moves 100 units at a time. Accept positions within half a step plus a margin.
const ARRIVAL_TOLERANCE = 60;

export function stepTowards(from: Position, to: Position): Direction | undefined {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.max(Math.abs(dx), Math.abs(dy)) <= ARRIVAL_TOLERANCE) return;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'up' : 'down';
}
