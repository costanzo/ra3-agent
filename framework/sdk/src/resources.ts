import type { Point, Snapshot } from './index';
import { queryType } from './catalog';
import { nextStep } from './navigation';
import { terrainAt, type OreNode } from './terrain';

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** OreNode's facing points toward the loading side. TUC 1.12 refinery centers are 180 units away. */
export function refinerySite(node: OreNode): Point {
  return { x: node.x + 180 * Math.cos(node.angle), y: node.y + 180 * Math.sin(node.angle) };
}

/** Automatic placement must have the same unique ore axis as Bridge. */
export function pairedOreNode(nodes: readonly OreNode[] | undefined, site: Point): OreNode | undefined {
  let match: OreNode | undefined;
  for (const node of nodes ?? []) {
    if (!(distance(refinerySite(node), site) <= 25)) continue;
    if (match) return;
    match = node;
  }
  return match;
}

export type ResourceInput = Pick<Snapshot, 'terrain' | 'navigationGrid' | 'buildings' | 'enemies'>;

export function resourceView(input: ResourceInput) {
  const { buildings, terrain, navigationGrid } = input;
  const bases = buildings.filter(b => b.constructionYard);
  const self = bases.filter(b => b.ownership === 'local');
  const allies = bases.filter(b => b.ownership === 'ally');
  const visibleEnemies = bases.filter(b => b.ownership === 'enemy');
  const starts = terrain?.landmarks?.starts;
  const unassigned = starts?.filter(s => ![...self, ...allies].some(b => distance(s, b.position) < 250));
  const enemyStarts = unassigned?.map(start => ({
    start,
    evidence: visibleEnemies.some(b => distance(start, b.position) < 250)
      ? ('visible_base' as const)
      : ('possible' as const),
  }));
  const oreNodes = terrain?.landmarks?.oreNodes;
  function expansions(from: Point) {
    const threats = [...input.enemies, ...buildings.filter(b => b.ownership === 'enemy')];
    return oreNodes
      ?.map(node => {
        const position = refinerySite(node);
        const { surface, passability } = terrainAt(input, position);
        const blocked = passability === 'blocked' || surface === 'water';
        const reachability = blocked
          ? 'unreachable'
          : !navigationGrid || passability === 'unknown' || terrainAt(input, from).passability !== 'passable'
            ? 'unknown'
            : nextStep(from, position, navigationGrid).state === 'unreachable'
              ? 'unreachable'
              : 'reachable';
        const occupied = buildings.find(
          b =>
            distance(b.position, position) <= 90 ||
            (queryType(b.typeId) === 'refinery' && distance(b.position, node) <= 210),
        );
        return {
          node,
          position,
          occupied,
          reachability,
          threats: threats.filter(t => distance(t.position, position) <= 500).length,
          distance: distance(from, position),
        } as const;
      })
      .sort(
        (a, b) =>
          Number(!!a.occupied) - Number(!!b.occupied) ||
          reachRank[a.reachability] - reachRank[b.reachability] ||
          a.threats - b.threats ||
          a.distance - b.distance,
      );
  }
  return { self, allies, visibleEnemies, starts, enemyStarts, oreNodes, expansions };
}

const reachRank = { reachable: 0, unknown: 1, unreachable: 2 };
