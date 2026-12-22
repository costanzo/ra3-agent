import type { Direction, Point } from './index';
import { directPathStep, hasArrived, MOVE_STEP, type PathLimit, type PathStep } from './navigation';
import { elevationAt, type Terrain } from './terrain';

const offsets = [
  { direction: 'right', dx: 1, dy: 0 },
  { direction: 'left', dx: -1, dy: 0 },
  { direction: 'up', dx: 0, dy: 1 },
  { direction: 'down', dx: 0, dy: -1 },
] as const satisfies readonly { direction: Direction; dx: number; dy: number }[];

// A heuristic for ground units when the game exposes only an elevation map.
const maximumGrade = 0.65;
const maximumSampleSpacing = 20;
const maximumCachedQueries = 256;
const unreachable: PathStep = { state: 'unreachable' };

export class TerrainPathfinder {
  private readonly cache = new Map<string, PathStep>();
  private readonly segments: number;

  constructor(private readonly terrain: Terrain) {
    this.segments = Math.ceil(MOVE_STEP / Math.min(maximumSampleSpacing, terrain.step / 2));
  }

  nextStep(from: Point, target: Point, limit?: PathLimit): PathStep {
    const direct = directPathStep(from, target);
    if (direct.state !== 'move') return direct;
    const key = JSON.stringify([from.x, from.y, target.x, target.y, limit?.origin.x, limit?.origin.y, limit?.radius]);
    const cached = this.cache.get(key);
    if (cached) return cached;
    const result = this.search(from, target, direct.direction, limit);
    if (this.cache.size >= maximumCachedQueries) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, result);
    return result;
  }

  private search(from: Point, target: Point, preferred: Direction, limit?: PathLimit): PathStep {
    const { terrain } = this;
    if (
      from.x < 0 ||
      from.x > terrain.width ||
      from.y < 0 ||
      from.y > terrain.height ||
      target.x < 0 ||
      target.x > terrain.width ||
      target.y < 0 ||
      target.y > terrain.height
    )
      return unreachable;

    // Anchor nodes to the current unit position. Each edge can be issued as
    // one movement command, including turns near a ramp.
    const startX = Math.floor(from.x / MOVE_STEP);
    const startY = Math.floor(from.y / MOVE_STEP);
    const originX = from.x - startX * MOVE_STEP;
    const originY = from.y - startY * MOVE_STEP;
    const width = Math.floor((terrain.width - originX) / MOVE_STEP) + 1;
    const height = Math.floor((terrain.height - originY) / MOVE_STEP) + 1;
    const area = width * height;
    // Keep a bounded search when a caller supplies an unusually large map.
    if (area > 16384) return unreachable;

    const preferredIndex = offsets.findIndex(offset => offset.direction === preferred);
    const order = [preferredIndex, ...offsets.map((_, i) => i).filter(i => i !== preferredIndex)];
    const start = startY * width + startX;
    const queue = new Int32Array(area);
    const firstMove = new Uint8Array(area);
    firstMove[start] = offsets.length + 1;
    queue[0] = start;
    let length = 1;
    for (let index = 0; index < length; index++) {
      const cell = queue[index];
      const x = cell % width;
      const y = Math.floor(cell / width);
      const position = { x: originX + x * MOVE_STEP, y: originY + y * MOVE_STEP };
      for (const turn of order) {
        const { dx, dy } = offsets[turn];
        const nextX = x + dx;
        const nextY = y + dy;
        if (nextX < 0 || nextX >= width || nextY < 0 || nextY >= height) continue;
        const neighbor = nextY * width + nextX;
        if (firstMove[neighbor]) continue;
        const point = { x: position.x + dx * MOVE_STEP, y: position.y + dy * MOVE_STEP };
        if (limit && Math.hypot(point.x - limit.origin.x, point.y - limit.origin.y) > limit.radius) continue;
        if (!this.canCross(position, dx, dy)) continue;
        const first = index === 0 ? turn + 1 : firstMove[cell];
        if (hasArrived(point, target)) return { state: 'move', direction: offsets[first - 1].direction };
        firstMove[neighbor] = first;
        queue[length++] = neighbor;
      }
    }
    return unreachable;
  }

  private canCross(from: Point, dx: number, dy: number): boolean {
    const { terrain } = this;
    const spacing = MOVE_STEP / this.segments;
    let previous = elevationAt(terrain, from);
    if (previous === undefined) return false;
    for (let i = 1; i <= this.segments; i++) {
      const elevation = elevationAt(terrain, {
        x: from.x + dx * spacing * i,
        y: from.y + dy * spacing * i,
      });
      if (
        elevation === undefined ||
        (terrain.waterHeight !== null && elevation <= terrain.waterHeight) ||
        Math.abs(elevation - previous) > maximumGrade * spacing
      )
        return false;
      previous = elevation;
    }
    return true;
  }
}
