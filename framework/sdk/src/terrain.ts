import type { Point, Snapshot } from './index';
// Navigation grid coordinates use 100 world units per cell.
export const gridCellSize = 100;

export type OreNode = Point & { readonly angle: number };
export type StartPoint = Point & { readonly slot: number };

export interface Terrain {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly step: number;
  readonly columns: number;
  readonly rows: number;
  readonly elevations: readonly number[];
  readonly waterHeight: number | null;
  readonly landmarks?: { readonly starts: readonly StartPoint[]; readonly oreNodes: readonly OreNode[] };
}

export interface MapBounds extends Point {
  readonly width: number;
  readonly height: number;
}

type MapData = Pick<Snapshot, 'terrain' | 'navigationGrid'>;
type Grid = NonNullable<Snapshot['navigationGrid']>;

export function validTerrain(t?: Terrain): t is Terrain {
  if (
    !t ||
    !Number.isFinite(t.width) ||
    t.width <= 0 ||
    !Number.isFinite(t.height) ||
    t.height <= 0 ||
    !Number.isInteger(t.step) ||
    t.step <= 0 ||
    t.rows !== Math.ceil(t.height / t.step) + 1 ||
    t.columns !== Math.ceil(t.width / t.step) + 1 ||
    t.rows > 193 ||
    t.columns > 193 ||
    !(t.waterHeight === null || Number.isFinite(t.waterHeight)) ||
    !Array.isArray(t.elevations) ||
    t.elevations.length !== t.rows * t.columns ||
    !t.elevations.every(Number.isFinite)
  )
    return false;
  const inside = (p: Point) =>
    p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.y >= 0 && p.x <= t.width && p.y <= t.height;
  const data = t.landmarks;
  return (
    data === undefined ||
    (!!data &&
      Array.isArray(data.starts) &&
      data.starts.length <= 255 &&
      data.starts.every(s => inside(s) && Number.isInteger(s.slot) && s.slot > 0 && s.slot <= 255) &&
      Array.isArray(data.oreNodes) &&
      data.oreNodes.length <= 512 &&
      data.oreNodes.every(n => inside(n) && Number.isFinite(n.angle)))
  );
}

export function mapBounds({ terrain, navigationGrid: grid }: MapData): MapBounds | undefined {
  if (terrain) return { x: 0, y: 0, width: terrain.width, height: terrain.height };
  if (grid?.rows[0]?.length)
    return {
      x: grid.originX,
      y: grid.originY,
      width: grid.rows[0].length * gridCellSize,
      height: grid.rows.length * gridCellSize,
    };
}

/** Normalized display coordinates have their origin at the top left. */
export function worldToMap(bounds: MapBounds, point: Point): Point {
  return { x: (point.x - bounds.x) / bounds.width, y: 1 - (point.y - bounds.y) / bounds.height };
}

export function mapToWorld(bounds: MapBounds, point: Point): Point {
  return { x: bounds.x + point.x * bounds.width, y: bounds.y + (1 - point.y) * bounds.height };
}

export function worldToCell(grid: Grid, point: Point): Point | undefined {
  const x = Math.floor((point.x - grid.originX) / gridCellSize);
  const y = Math.floor((point.y - grid.originY) / gridCellSize);
  if (grid.rows[y]?.[x] !== undefined) return { x, y };
}

export function cellCenter(grid: Grid, cell: Point): Point | undefined {
  if (grid.rows[cell.y]?.[cell.x] !== undefined)
    return {
      x: grid.originX + (cell.x + 0.5) * gridCellSize,
      y: grid.originY + (cell.y + 0.5) * gridCellSize,
    };
}

/** Bilinear interpolation. The last interval can be shorter than the sampling step. */
export function elevationAt(t: Terrain, point: Point): number | undefined {
  const { x, y } = point;
  if (!(x >= 0 && x <= t.width && y >= 0 && y <= t.height)) return;
  const i = Math.min(Math.floor(x / t.step), t.columns - 2);
  const j = Math.min(Math.floor(y / t.step), t.rows - 2);
  const dx = (x - i * t.step) / Math.min(t.step, t.width - i * t.step);
  const dy = (y - j * t.step) / Math.min(t.step, t.height - j * t.step);
  const row = (start: number) => t.elevations[start] * (1 - dx) + t.elevations[start + 1] * dx;
  const z = row(j * t.columns + i) * (1 - dy) + row((j + 1) * t.columns + i) * dy;
  return Number.isFinite(z) ? z : undefined;
}

export function terrainAt({ terrain, navigationGrid }: MapData, point: Point) {
  const cell = navigationGrid && worldToCell(navigationGrid, point);
  const tile = navigationGrid && cell && navigationGrid.rows[cell.y][cell.x];
  const z = terrain && elevationAt(terrain, point);
  const surface =
    z === undefined || terrain?.waterHeight == null ? 'unknown' : z > terrain.waterHeight ? 'land' : 'water';
  return { z, surface, passability: tile === '#' ? 'blocked' : tile === '.' ? 'passable' : 'unknown' } as const;
}
