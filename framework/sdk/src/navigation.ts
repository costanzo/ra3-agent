import type { Point } from './index';

export const arrivalRadius = 30;
export type PathStep =
  | { readonly state: 'arrived' | 'unreachable' }
  | { readonly state: 'move'; readonly target: Point };

export interface PathLimit {
  readonly origin: Point;
  readonly radius: number;
}

export function directPathStep(from: Point, target: Point, limit?: PathLimit): PathStep {
  if (![from.x, from.y, target.x, target.y].every(Number.isFinite)) return { state: 'unreachable' };
  if (limit && Math.hypot(target.x - limit.origin.x, target.y - limit.origin.y) > limit.radius)
    return { state: 'unreachable' };
  if (Math.hypot(target.x - from.x, target.y - from.y) <= arrivalRadius) return { state: 'arrived' };
  return { state: 'move', target };
}

export function neighbors(from: Point, target: Point) {
  const dx = target.x - from.x;
  const dy = target.y - from.y;
  const x = dx >= 0 ? 1 : -1;
  const y = dy >= 0 ? 1 : -1;
  return Math.abs(dx) >= Math.abs(dy)
    ? [
        [x, 0],
        [0, y],
        [0, -y],
        [-x, 0],
      ]
    : [
        [0, y],
        [x, 0],
        [-x, 0],
        [0, -y],
      ];
}
