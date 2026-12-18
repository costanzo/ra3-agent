// Read-only analysis of Allied native Runner recordings. Money belongs to the player,
// so report balance increases independently from truck visits.
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { replayProduction } from './replay-production.mjs';

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const round = x => Math.round(x * 100) / 100;
const nearest = (items, point) => items.reduce((best, p) =>
  !best || distance(point, p) < distance(point, best) ? p : best, undefined);

// A structure can exist in the snapshot without appearing in the replay's player commands.
export function auditReplay(buffer) {
  const production = replayProduction(buffer);
  const records = production.structures.filter(c => c.id === 521 && c.template === 0x8ece261c)
    .map(c => c.placement);
  return { records, ...production };
}

function truckFor(s, unit, terrain, refineries) {
  const site = nearest((s.structures ?? []).filter(b => b.kind === 'refinery').map(b => b.position), unit.position);
  if (!site || distance(site, unit.position) > 150) return;
  const node = nearest(terrain.landmarks.oreNodes, site);
  if (!node || distance(node, site) > 350) return;
  const building = s.buildings?.find(b => b.position && refineries.has(b.id) && distance(b.position, site) < 1);
  const placed = refineries.get(building?.id);
  const dx = site.x - node.x, dy = site.y - node.y;
  return {
    id: unit.id, site, node, first: s.sequence, firstAt: s.capturedAt,
    refineryId: building?.id, refineryFirst: placed?.frame,
    spawnAfterRefineryMs: placed && s.capturedAt - placed.at,
    separation: round(distance(node, site)), spawnDistance: round(distance(site, unit.position)),
    lateral: round(dy * Math.cos(node.angle) - dx * Math.sin(node.angle)),
    spawnBearing: round(Math.atan2(unit.position.y - site.y, unit.position.x - site.x) * 180 / Math.PI),
    visits: 0, returns: 0, centerMs: 0, cycles: [],
  };
}

// Compare the observed path with the dock axis. Neither the model's bones nor
// the vehicle's internal docking state are present in a Runner recording.
function lane(truck, p) {
  const { site, node } = truck;
  const dx = node.x - site.x, dy = node.y - site.y;
  const x = p.x - site.x, y = p.y - site.y;
  const length = Math.hypot(dx, dy);
  if (!length) return;
  return { along: round((dx * x + dy * y) / length), across: round((dx * y - dy * x) / length) };
}

// BaseMiner.xml specifies 2 s for delivery. Test for an arc inside that window
// after the truck reaches the building center. Exclude both transition edges.
function centerArc(truck, points) {
  if (!points || points.length < 8 || points[0].ms > 400 || points.at(-1).ms < 1700) return;
  if (points.some((p, i) => i && (p.ms <= points[i - 1].ms || p.ms - points[i - 1].ms > 300))) return;
  const a = points[0], b = points[Math.floor(points.length / 2)], c = points.at(-1);
  const bx = b.x - a.x, by = b.y - a.y, cx = c.x - a.x, cy = c.y - a.y;
  const det = 2 * (bx * cy - by * cx);
  if (Math.abs(det) < 1) return;
  const bb = bx * bx + by * by, cc = cx * cx + cy * cy;
  const center = { x: a.x + (cy * bb - by * cc) / det, y: a.y + (bx * cc - cx * bb) / det };
  const radius = distance(a, center);
  const error = Math.max(...points.map(p => Math.abs(distance(p, center) - radius)));
  // Reject nearly straight tracks and require all the other samples to fit.
  if (distance(a, c) < radius || error > 1) return;
  return { center: lane(truck, center), radius: round(radius), maxError: round(error), samples: points.length };
}

function sample(truck, s, p, terrain) {
  const frame = s.sequence;
  const d = distance(truck.site, p);
  if (p.x < 0 || p.x > terrain.width || p.y < 0 || p.y > terrain.height) {
    truck.outside ??= { frame, x: round(p.x), y: round(p.y) };
  }
  if (!s.structures?.some(b => b.kind === 'refinery' && distance(b.position, truck.site) < 1)
      || (truck.refineryId !== undefined && !s.buildings?.some(b => b.id === truck.refineryId))) {
    delete truck.since;
    return;
  }
  const previous = truck.cycles.at(-1);
  if (distance(truck.node, p) <= 55 && (!previous || previous.exit !== undefined)) {
    if (previous) {
      previous.nextOre = frame;
      previous.roundTripMs = s.capturedAt - previous.oreAt;
      previous.finalExit = previous.lastExit;
    }
    truck.visits++;
    truck.cycles.push({ ore: frame, oreAt: s.capturedAt, oreAfterSpawnMs: s.capturedAt - truck.firstAt });
  }
  const cycle = truck.cycles.at(-1);
  if (!cycle) return;
  if (cycle.exit === undefined && (!cycle.closest || d < cycle.closest.distance)) {
    cycle.closest = { frame, distance: d, x: round(p.x), y: round(p.y) };
  }
  if (d <= 55 && cycle.dock === undefined) {
    cycle.dock = frame;
    cycle.oreToDockMs = s.capturedAt - cycle.oreAt;
    truck.returns++;
  }
  if (truck.visits <= 2) {
    const offset = lane(truck, p);
    const key = cycle.dock === undefined ? 'maxApproachSide' : 'maxSide';
    if (offset && (!cycle[key] || Math.abs(offset.across) > Math.abs(cycle[key].across))) {
      cycle[key] = { frame, ...offset };
    }
  }
  if (cycle.dock !== undefined) {
    if (d > 55 && !cycle.out) {
      cycle.exit ??= frame;
      cycle.lastExit = frame;
    } else if (d <= 55 && cycle.out) {
      cycle.reentries = (cycle.reentries ?? 0) + 1;
    }
    cycle.out = d > 55;
    if (d <= 2 && cycle.nearCenter === undefined) {
      cycle.nearCenter = frame;
      cycle.centerAt = s.capturedAt;
    }
    if (cycle.centerAt !== undefined && truck.visits <= 2) {
      const ms = s.capturedAt - cycle.centerAt;
      if (ms >= 200 && ms <= 1900) (cycle.points ??= []).push({ ms, x: p.x, y: p.y });
    }
  }
  if (d === 0 && p.z === truck.site.z) {
    truck.since ??= s.capturedAt;
    truck.centerMs = Math.max(truck.centerMs, s.capturedAt - truck.since);
  } else delete truck.since;
}

function summarizeCycle(truck, { oreAt, out, lastExit, centerAt, points, closest, ...cycle }) {
  return {
    ...cycle,
    closest: { ...closest, distance: round(closest.distance) },
    centerArc: centerArc(truck, points),
  };
}

// A surviving collector can resume work at a replacement on the same footprint.
// Keep the original truck's trips intact. Require a fresh ore visit while the new
// building exists, so an approach that began at the old plant cannot count.
function sampleRebuild(game, truck, s, position) {
  if (truck.refineryId === undefined || !s.buildings ||
      s.buildings.some(b => b.id === truck.refineryId)) return;
  const replacement = s.buildings.find(b => b.id != null && b.ownership === 'local' && b.typeId === '0x8ECE261C'
    && b.position && distance(b.position, truck.site) < 1);
  if (!replacement) return;
  let route = game.rebuilds.find(r => r.id === truck.id && r.refineryId === replacement.id);
  if (!route) {
    if (distance(position, truck.node) > 55) return;
    route = {
      id: truck.id, originalRefineryId: truck.refineryId, refineryId: replacement.id,
      refineryFirst: game.refineries.get(replacement.id).frame,
      site: replacement.position, node: truck.node, firstAt: truck.firstAt,
      visits: 0, returns: 0, centerMs: 0, cycles: [],
    };
    game.rebuilds.push(route);
  }
  sample(route, s, position, game.terrain);
}

function summarizeRoute({ since, firstAt, cycles, ...route }) {
  return { ...route, firstCycles: cycles.slice(0, 2).map(c => summarizeCycle(route, c)) };
}

export async function audit(lines) {
  const games = new Map();
  for await (const line of lines) {
    if (!line.trim()) continue;
    const { snapshot: s, results, matchId } = JSON.parse(line);
    const id = s?.matchId ?? matchId;
    if (!id) continue;
    if (!games.has(id)) games.set(id, {
      matchId: id, trucks: new Map(), refineries: new Map(), rebuilds: [], submitted: 0, orders: new Map(), placements: [],
    });
    const game = games.get(id);
    for (const r of results ?? []) if (r.status === 'submitted') {
      game.submitted++;
      if (r.action.type === 'place' && r.action.kind === 'refinery') {
        game.placements.push({ frame: s?.sequence, producer: r.action.buildingId, position: r.action.position });
      }
      const unit = r.action.unitId;
      if (unit) game.orders.set(unit, (game.orders.get(unit) ?? 0) + 1);
    }
    if (!s) continue;
    for (const b of s.buildings ?? []) {
      if (b.ownership === 'local' && b.typeId === '0x8ECE261C' && b.position && !game.refineries.has(b.id)) {
        game.refineries.set(b.id, { frame: s.sequence, at: s.capturedAt });
      }
    }
    if (s.terrain) game.terrain = s.terrain;
    const credits = s.economy?.credits;
    if (Number.isFinite(credits) && Number.isFinite(game.credits) && credits > game.credits) {
      game.firstIncrease ??= s.sequence;
    }
    game.credits = credits;
    if (!game.terrain?.landmarks?.oreNodes) continue;
    const seen = new Set();
    for (const u of s.observedUnits ?? []) {
      if (u.ownership !== 'local' || u.typeId !== '0x2A196E71' || !u.position) continue;
      const truck = game.trucks.get(u.id) ?? truckFor(s, u, game.terrain, game.refineries);
      if (!truck) continue;
      game.trucks.set(u.id, truck);
      seen.add(u.id);
      sample(truck, s, u.position, game.terrain);
      sampleRebuild(game, truck, s, u.position);
    }
    for (const truck of game.trucks.values()) if (!seen.has(truck.id)) delete truck.since;
    for (const route of game.rebuilds) {
      if (!seen.has(route.id) || !s.buildings?.some(b => b.id === route.refineryId)) delete route.since;
    }
  }
  return [...games.values()].map(({ terrain, orders, trucks, refineries, rebuilds, ...game }) => ({
    ...game, map: terrain?.name,
    trucks: [...trucks.values()].map(truck => ({
      ...summarizeRoute(truck), orders: orders.get(truck.id) ?? 0,
    })),
    rebuilds: rebuilds.map(summarizeRoute),
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length < 3) throw new Error('用法：node scripts/audit-harvest.mjs <录制.jsonl 或重播.RA3Replay> ...');
  for (const file of process.argv.slice(2)) {
    if (/\.ra3replay$/i.test(file)) {
      console.log(JSON.stringify({ file, ...auditReplay(await readFile(file)) }));
      continue;
    }
    const input = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
    console.log(JSON.stringify({ file, games: await audit(input) }));
  }
}
