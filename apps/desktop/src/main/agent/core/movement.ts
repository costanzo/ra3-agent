import type { Direction, Position } from './contracts';

// The Bridge moves 100 units at a time. Accept positions within half a step plus a margin.
export const MOVE_STEP = 100;
export const ARRIVAL_TOLERANCE = 60;
export type PathStep =
  | { readonly state: 'arrived' | 'unreachable' }
  | { readonly state: 'move'; readonly direction: Direction };

export function directPathStep(from: Position, target: Position): PathStep {
  if (![from.x, from.y, target.x, target.y].every(Number.isFinite)) return { state: 'unreachable' };
  const direction = stepTowards(from, target);
  return direction ? { state: 'move', direction } : { state: 'arrived' };
}

export function hasArrived(from: Position, to: Position): boolean {
  return Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) <= ARRIVAL_TOLERANCE;
}

export function stepTowards(from: Position, to: Position): Direction | undefined {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (hasArrived(from, to)) return;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'up' : 'down';
}
