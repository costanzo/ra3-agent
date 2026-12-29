import type { Point } from './index';
import { directPathStep, neighbors, type PathLimit, type PathStep } from './navigation';
import { elevationAt, validTerrain, type Terrain } from './terrain';

const nodeSpacing = 100;
// A heuristic for ground units when the game exposes only an elevation map.
const maximumGrade = 0.65;
const maximumSampleSpacing = 20;
const maximumCachedQueries = 256;
const unreachable: PathStep = { state: 'unreachable' };

export class TerrainPathfinder {
  private readonly cache = new Map<string, PathStep>();
  constructor(private readonly terrain: Terrain) {}

  nextStep(from: Point, target: Point, limit?: PathLimit): PathStep {
    const direct = directPathStep(from, target, limit);
    if (direct.state !== 'move') return direct;
    const key = JSON.stringify([from.x, from.y, target.x, target.y, limit?.origin.x, limit?.origin.y, limit?.radius]);
    const cached = this.cache.get(key);
    if (cached) return cached;
    const result = this.search(from, target, limit);
    if (this.cache.size >= maximumCachedQueries) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, result);
    return result;
  }

  private search(from: Point, target: Point, limit?: PathLimit): PathStep {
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
    const startX = Math.floor(from.x / nodeSpacing);
    const startY = Math.floor(from.y / nodeSpacing);
    const originX = from.x - startX * nodeSpacing;
    const originY = from.y - startY * nodeSpacing;
    const width = Math.floor((terrain.width - originX) / nodeSpacing) + 1;
    const height = Math.floor((terrain.height - originY) / nodeSpacing) + 1;
    const area = width * height;
    // Keep a bounded search when a caller supplies an unusually large map.
    if (area > 16384) return unreachable;

    const offsets = neighbors(from, target);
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
      const position = { x: originX + x * nodeSpacing, y: originY + y * nodeSpacing };
      if (Math.hypot(target.x - position.x, target.y - position.y) <= nodeSpacing && this.canCross(position, target)) {
        if (index === 0) return { state: 'move', target };
        const [dx, dy] = offsets[firstMove[cell] - 1];
        return { state: 'move', target: { x: from.x + dx * nodeSpacing, y: from.y + dy * nodeSpacing } };
      }
      for (let turn = 0; turn < offsets.length; turn++) {
        const [dx, dy] = offsets[turn];
        const nextX = x + dx;
        const nextY = y + dy;
        if (nextX < 0 || nextX >= width || nextY < 0 || nextY >= height) continue;
        const neighbor = nextY * width + nextX;
        if (firstMove[neighbor]) continue;
        const point = { x: position.x + dx * nodeSpacing, y: position.y + dy * nodeSpacing };
        if (limit && Math.hypot(point.x - limit.origin.x, point.y - limit.origin.y) > limit.radius) continue;
        if (!this.canCross(position, point)) continue;
        firstMove[neighbor] = index === 0 ? turn + 1 : firstMove[cell];
        queue[length++] = neighbor;
      }
    }
    return unreachable;
  }

  canCross(from: Point, to: Point): boolean {
    const { terrain } = this;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length)) return false;
    let previous = elevationAt(terrain, from);
    if (previous === undefined || (terrain.waterHeight !== null && previous <= terrain.waterHeight)) return false;
    if (!length) return true;
    const segments = Math.ceil(length / Math.min(maximumSampleSpacing, terrain.step / 2));
    const spacing = length / segments;
    for (let i = 1; i <= segments; i++) {
      const elevation = elevationAt(terrain, {
        x: from.x + (dx * i) / segments,
        y: from.y + (dy * i) / segments,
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

// The worker freezes static terrain once per match. Never reuse a path for a changed map.
const paths = new WeakMap<Terrain, TerrainPathfinder>();

/** Estimate a ground step from elevation and water level. With no map, only check distance and limits. */
export function nextStep(from: Point, target: Point, terrain?: Terrain, limit?: PathLimit): PathStep {
  if (!terrain) return directPathStep(from, target, limit);
  let finder = paths.get(terrain);
  if (!finder) {
    if (!validTerrain(terrain)) return unreachable;
    finder = new TerrainPathfinder(terrain);
    if (Object.isFrozen(terrain) && Object.isFrozen(terrain.elevations)) paths.set(terrain, finder);
  }
  return finder.nextStep(from, target, limit);
}
