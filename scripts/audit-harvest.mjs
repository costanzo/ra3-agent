// Read-only analysis of Allied native Runner recordings. Money belongs to the player,
// so report balance increases independently from truck visits.
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const round = x => Math.round(x * 100) / 100;
const nearest = (items, point) => items.reduce((best, p) =>
  !best || distance(point, p) < distance(point, best) ? p : best, undefined);

// Only recognize the tagged single-refinery placement seen in TUC 1.12 replays.
// No matching record does not establish that no building was placed.
export function refineryRecords(buffer) {
  const marker = Buffer.from('101c26ce8e0100000007', 'hex');
  const records = [];
  for (let i = buffer.indexOf(marker); i >= 0; i = buffer.indexOf(marker, i + 1)) {
    const offset = i + marker.length;
    if (offset + 18 > buffer.length || buffer[offset + 12] !== 1 || buffer[offset + 17] !== 255) continue;
    const [x, y, z, angle] = [0, 4, 8, 13].map(field => buffer.readFloatLE(offset + field));
    if ([x, y, z, angle].every(Number.isFinite)) records.push({ offset, x, y, z, angle });
  }
  return records;
}

function truckFor(s, unit, terrain) {
  const site = nearest((s.structures ?? []).filter(b => b.kind === 'refinery').map(b => b.position), unit.position);
  if (!site || distance(site, unit.position) > 150) return;
  const node = nearest(terrain.landmarks.oreNodes, site);
  if (!node || distance(node, site) > 350) return;
  const dx = site.x - node.x, dy = site.y - node.y;
  return {
    id: unit.id, site, node, first: s.sequence, separation: round(distance(node, site)),
    lateral: round(dy * Math.cos(node.angle) - dx * Math.sin(node.angle)),
    spawnBearing: round(Math.atan2(unit.position.y - site.y, unit.position.x - site.x) * 180 / Math.PI),
    visits: 0, returns: 0, centerMs: 0, cycles: [],
  };
}

function sample(truck, s, p, terrain) {
  const frame = s.sequence;
  const d = distance(truck.site, p);
  if (p.x < 0 || p.x > terrain.width || p.y < 0 || p.y > terrain.height) {
    truck.outside ??= { frame, x: round(p.x), y: round(p.y) };
  }
  if (!s.structures?.some(b => b.kind === 'refinery' && distance(b.position, truck.site) < 1)) {
    delete truck.since;
    return;
  }
  if (distance(truck.node, p) <= 55 && (!truck.visits || truck.visits === truck.returns)) {
    truck.visits++;
    truck.cycles.push({ ore: frame });
  }
  const cycle = truck.cycles.at(-1);
  if (!cycle) return;
  if (cycle.exit === undefined && (!cycle.closest || d < cycle.closest.distance)) {
    cycle.closest = { frame, distance: d, x: round(p.x), y: round(p.y) };
  }
  if (d <= 55 && cycle.dock === undefined) {
    cycle.dock = frame;
    truck.returns++;
  }
  if (cycle.dock !== undefined && d > 55) cycle.exit ??= frame;
  if (d === 0 && p.z === truck.site.z) {
    truck.since ??= s.capturedAt;
    truck.centerMs = Math.max(truck.centerMs, s.capturedAt - truck.since);
  } else delete truck.since;
}

export async function audit(lines) {
  const games = new Map();
  for await (const line of lines) {
    if (!line.trim()) continue;
    const { snapshot: s, results, matchId } = JSON.parse(line);
    const id = s?.matchId ?? matchId;
    if (!id) continue;
    if (!games.has(id)) games.set(id, { matchId: id, trucks: new Map(), submitted: 0, orders: new Map(), placements: [] });
    const game = games.get(id);
    for (const r of results ?? []) if (r.status === 'submitted') {
      game.submitted++;
      if (r.action.type === 'place' && r.action.kind === 'refinery') {
        game.placements.push({ frame: s?.sequence, position: r.action.position });
      }
      const unit = r.action.unitId;
      if (unit) game.orders.set(unit, (game.orders.get(unit) ?? 0) + 1);
    }
    if (!s) continue;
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
      const truck = game.trucks.get(u.id) ?? truckFor(s, u, game.terrain);
      if (!truck) continue;
      game.trucks.set(u.id, truck);
      seen.add(u.id);
      sample(truck, s, u.position, game.terrain);
    }
    for (const truck of game.trucks.values()) if (!seen.has(truck.id)) delete truck.since;
  }
  return [...games.values()].map(({ terrain, orders, trucks, ...game }) => ({
    ...game, map: terrain?.name,
    trucks: [...trucks.values()].map(({ since, cycles, ...truck }) => ({
      ...truck, orders: orders.get(truck.id) ?? 0,
      firstCycles: cycles.slice(0, 2).map(c => ({ ...c, closest: { ...c.closest, distance: round(c.closest.distance) } })),
    })),
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length < 3) throw new Error('用法：node scripts/audit-harvest.mjs <录制.jsonl 或重播.RA3Replay> ...');
  for (const file of process.argv.slice(2)) {
    if (/\.ra3replay$/i.test(file)) {
      console.log(JSON.stringify({ file, records: refineryRecords(await readFile(file)) }));
      continue;
    }
    const input = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
    console.log(JSON.stringify({ file, games: await audit(input) }));
  }
}
