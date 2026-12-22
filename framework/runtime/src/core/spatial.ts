import type { Position } from './contracts';

export function withinRadius(a: Position, b: Position, radius: number): boolean {
  return radius >= 0 && Math.hypot(a.x - b.x, a.y - b.y) <= radius;
}
