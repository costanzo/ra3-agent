import type { AgentManager, Direction, Position } from '../contracts';
import { directPathStep, hasArrived, MOVE_STEP, type PathStep } from '../movement';
import { withinRadius } from '../spatial';
import type { MapManager } from './map-manager';

interface PathLimit {
  readonly origin: Position;
  readonly radius: number;
}

const directions: Readonly<Record<Direction, readonly [number, number]>> = {
  right: [1, 0], left: [-1, 0], up: [0, 1], down: [0, -1],
};
const directionOrder: readonly Direction[] = ['right', 'left', 'up', 'down'];

export class PathManager implements AgentManager {
  readonly id = 'path';

  constructor(private readonly map: MapManager) {}

  nextStep(from: Position, target: Position, limit?: PathLimit): PathStep {
    const direct = directPathStep(from, target);
    const grid = this.map.navigationGrid();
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
        if (limit && !withinRadius(position, limit.origin, limit.radius)) continue;
        const firstStep = first ?? direction;
        if (hasArrived(position, target)) return { state: 'move', direction: firstStep };
        queue.push({ x: nextX, y: nextY, first: firstStep });
      }
    }
    return { state: 'unreachable' };
  }
}
