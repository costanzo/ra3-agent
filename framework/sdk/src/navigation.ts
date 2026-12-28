import type { Point, Snapshot } from './index';
import { cellCenter, worldToCell } from './terrain';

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

export function nextStep(from: Point, target: Point, grid?: Snapshot['navigationGrid'], limit?: PathLimit): PathStep {
  const direct = directPathStep(from, target, limit);
  if (!grid || direct.state !== 'move') return direct;
  const start = worldToCell(grid, from);
  const end = worldToCell(grid, target);
  if (!start || !end || grid.rows[start.y][start.x] !== '.' || grid.rows[end.y][end.x] !== '.')
    return { state: 'unreachable' };
  if (start.x === end.x && start.y === end.y) return direct;

  const width = grid.rows[0].length;
  const visited = new Uint8Array(width * grid.rows.length);
  visited[start.y * width + start.x] = 1;
  const queue: { cell: Point; first?: Point }[] = [{ cell: start }];
  const offsets = neighbors(from, target);
  for (let i = 0; i < queue.length; i++) {
    const { cell, first } = queue[i];
    for (const [dx, dy] of offsets) {
      const x = cell.x + dx;
      const y = cell.y + dy;
      const index = y * width + x;
      if (grid.rows[y]?.[x] !== '.' || visited[index]) continue;
      if (x === end.x && y === end.y) return { state: 'move', target: first ?? target };
      visited[index] = 1;
      const center = cellCenter(grid, { x, y })!;
      if (limit && Math.hypot(center.x - limit.origin.x, center.y - limit.origin.y) > limit.radius) continue;
      queue.push({ cell: { x, y }, first: first ?? center });
    }
  }
  return { state: 'unreachable' };
}
