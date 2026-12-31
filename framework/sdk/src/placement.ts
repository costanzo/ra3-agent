import type { Location, Point, Snapshot, Structure } from './index';
import { queryType, gameObject } from './catalog';
import { distance, pairedOreNode, refinerySite, resourceView, type ResourceInput } from './resources';
import { terrainAt } from './terrain';

// Conservative planning margins for the Allied opening, not engine collision shapes.
const radii: Partial<Record<Structure, number>> = {
  power_plant: 70,
  barracks: 75,
  refinery: 85,
  war_factory: 110,
  airfield: 120,
  AlliedNavalYard: 120,
};
const range = 450;
export type Plot = { readonly kind: Structure; readonly position: Point };
export type SiteFailure =
  | 'invalid'
  | 'range'
  | 'occupied'
  | 'reserved'
  | 'ore_conflict'
  | 'no_ore'
  | 'outside'
  | 'unknown'
  | 'water'
  | 'land'
  | 'slope'
  | 'rejected';
export interface SiteCandidate {
  readonly position: Location;
  readonly reason?: SiteFailure;
}

type SiteInput = ResourceInput & Pick<Snapshot, 'structures'>;
export interface SiteOptions {
  readonly near?: Point;
  readonly reserved?: readonly Plot[];
  readonly rejected?: readonly Point[];
  readonly unitPositions?: readonly Point[];
}

function footprint(type?: string) {
  const kind = queryType(type);
  if (kind === 'construction_yard') return 90;
  return kind && Object.hasOwn(radii, kind) ? radii[kind as Structure]! : gameObject(type)?.cost ? 90 : 65;
}

export function inspectSite(
  input: SiteInput,
  yard: Point,
  kind: Structure,
  position: Location,
  options: SiteOptions = {},
): SiteFailure | undefined {
  const radius = footprint(kind);
  const water = gameObject(kind)?.water === true;
  if (![position.x, position.y, position.z, yard.x, yard.y].every(Number.isFinite)) return 'invalid';
  // A deployed yard can sit a fraction of a cell away from the map start.
  if (distance(yard, position) > range + (kind === 'refinery' ? 15 : 0)) return 'range';
  if (options.rejected?.some(p => distance(p, position) < 60)) return 'rejected';
  if (
    distance(yard, position) < radius + 90 ||
    options.unitPositions?.some(p => distance(p, position) <= radius) ||
    input.buildings.some(b => distance(b.position, position) < radius + footprint(b.typeId)) ||
    input.structures.some(b => distance(b.position, position) < radius + footprint(b.kind))
  )
    return 'occupied';
  if (options.reserved?.some(b => distance(b.position, position) < radius + footprint(b.kind))) return 'reserved';
  const nodes = input.terrain?.landmarks?.oreNodes;
  if (kind === 'refinery' && !pairedOreNode(nodes, position)) return 'no_ore';
  if (
    nodes?.some(
      n =>
        distance(n, position) < radius + 65 ||
        (kind !== 'refinery' && distance(refinerySite(n), position) < radius + radii.refinery! + 50),
    )
  )
    return 'ore_conflict';
  if (!input.terrain || !Number.isInteger(input.terrain.step) || input.terrain.step < 1) return 'unknown';
  // AlliedNavalYard.xml has a 75 × 45 half-box. Its rotated corners fit
  // within 90. Keep the wider 120 clearance above for traffic and obstacles.
  const terrainRadius = kind === 'AlliedNavalYard' ? 90 : radius;
  const steps = Math.max(2, Math.ceil(terrainRadius / Math.min(50, input.terrain.step)));
  for (let i = -steps; i <= steps; i++) {
    for (let j = -steps; j <= steps; j++) {
      const sample = terrainAt(input, {
        x: position.x + (i * terrainRadius) / steps,
        y: position.y + (j * terrainRadius) / steps,
      });
      if (sample.z === undefined) return 'outside';
      if (sample.surface === 'water' && !water) return 'water';
      if (water && sample.surface === 'land') return 'land';
      if (sample.surface === 'unknown') return 'unknown';
      if (!water && Math.abs(sample.z - position.z) > 12) return 'slope';
    }
  }
}

/** Returns both usable and rejected options in deterministic preference order. */
export function placementCandidates(
  input: SiteInput,
  yard: Point,
  kind: Structure,
  options: SiteOptions = {},
): SiteCandidate[] {
  const points: Point[] = [];
  if (kind === 'refinery') {
    for (const site of resourceView(input).expansions(yard) ?? []) points.push(site.position);
  } else {
    for (const radius of [240, 300, 360, 420]) {
      for (let i = 0; i < 16; i++) {
        const angle = (i * Math.PI) / 8;
        points.push({
          x: yard.x + Math.round(radius * Math.cos(angle)),
          y: yard.y + Math.round(radius * Math.sin(angle)),
        });
      }
    }
  }
  if (options.near) {
    const near = options.near;
    points.sort((a, b) => distance(a, near) - distance(b, near));
  }
  return points.map(point => {
    const position = { ...point, z: terrainAt(input, point).z ?? 0 };
    const reason = inspectSite(input, yard, kind, position, options);
    return reason ? { position, reason } : { position };
  });
}
