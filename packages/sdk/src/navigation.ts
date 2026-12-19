import type { Direction, Point as Position, Snapshot } from './index';

// Legacy direction orders move 100 units. Accept half a step plus a margin.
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

export interface PathLimit {
  readonly origin: Position;
  readonly radius: number;
}

const directions: Readonly<Record<Direction, readonly [number, number]>> = {
  right: [1, 0],
  left: [-1, 0],
  up: [0, 1],
  down: [0, -1],
};
const directionOrder: readonly Direction[] = ['right', 'left', 'up', 'down'];

export function nextStep(
  from: Position,
  target: Position,
  grid?: Snapshot['navigationGrid'],
  limit?: PathLimit,
): PathStep {
  const direct = directPathStep(from, target);
  if (!grid || direct.state !== 'move') return direct;

  const startX = Math.floor((from.x - grid.originX) / MOVE_STEP);
  const startY = Math.floor((from.y - grid.originY) / MOVE_STEP);
  if (grid.rows[startY]?.[startX] !== '.') return { state: 'unreachable' };

  const width = grid.rows[0].length;
  const visited = new Uint8Array(width * grid.rows.length);
  visited[startY * width + startX] = 1;
  const queue: { x: number; y: number; first?: Direction }[] = [{ x: startX, y: startY }];
  const order = [direct.direction, ...directionOrder.filter(direction => direction !== direct.direction)];
  for (let index = 0; index < queue.length; index++) {
    const { x, y, first } = queue[index];
    for (const direction of order) {
      const [dx, dy] = directions[direction];
      const nextX = x + dx;
      const nextY = y + dy;
      const cell = nextY * width + nextX;
      if (grid.rows[nextY]?.[nextX] !== '.' || visited[cell]) continue;
      visited[cell] = 1;
      const position = { x: from.x + (nextX - startX) * MOVE_STEP, y: from.y + (nextY - startY) * MOVE_STEP };
      if (limit && Math.hypot(position.x - limit.origin.x, position.y - limit.origin.y) > limit.radius) continue;
      const firstStep = first ?? direction;
      if (hasArrived(position, target)) return { state: 'move', direction: firstStep };
      queue.push({ x: nextX, y: nextY, first: firstStep });
    }
  }
  return { state: 'unreachable' };
}
