import test from 'node:test';
import assert from 'node:assert/strict';
import { audit, auditReplay } from './audit-harvest.mjs';
import { auditCommands } from './audit-commands.mjs';

function replay(...commands) {
  const int = n => Buffer.from([n, n >>> 8, n >>> 16, n >>> 24]);
  const packet = (kind, data) => Buffer.concat([int(42), Buffer.from([kind]), int(data.length), data, int(0)]);
  const body = Buffer.concat([Buffer.from([1]), int(commands.length), ...commands]);
  return Buffer.concat([
    Buffer.from('RA3 REPLAY HEADER'), Buffer.from([4]), int(1), int(12), int(3444), int(25830),
    Buffer.alloc(10), Buffer.from([1]), Buffer.alloc(12), int(12), int(8), Buffer.from('CNC3RPL\0'), int(0),
    packet(2, place), // an exact lookalike outside the command stream must be ignored
    packet(1, body), int(0x7fffffff), Buffer.from('RA3 REPLAY FOOTER'), int(42), Buffer.from([2]), int(26),
  ]);
}

const queue = Buffer.from('071204ed000000101c26ce8e00000000ff', 'hex');
const place = Buffer.from('091204ed000000101c26ce8e0100000007fc525d451b470f450000524301e4cb1640ff', 'hex');

test('reports typed commands in packet order and isolates counts by player and layout', () => {
  const select = Buffer.from('f61112010004ed000000ff', 'hex');
  const move = Buffer.from('1412070000803f0000004000004040ff', 'hex');
  const train = Buffer.from('051204060100000097bc9c1302010002000000ff', 'hex');
  const bytes = replay(select, move, train, queue, queue, place, Buffer.from('071aff', 'hex'),
    Buffer.from('ab130a03ffff00ff', 'hex'));
  const result = auditCommands(bytes, true);
  assert.equal(result.commandCount, 8);
  assert.equal(result.counts.length, 7);
  assert.deepEqual(result.commands.map(c => c.name),
    ['select_silent', 'move', 'train', 'build', 'build', 'place', 'build', 'unknown']);
  assert.deepEqual(result.commands[0].values, [1, 0, 237]);
  assert.deepEqual(result.commands[1].values, [[1, 2, 3]]);
  assert.deepEqual(result.commands[2].values, [262, 0x139cbc97, 1, 2]);
  assert.equal(result.counts[3].count, 2);
  assert.equal(result.commands[6].player, 3);
  assert.deepEqual(result.commands[7].values, [{ bytes: 3 }]);
  assert.equal(auditCommands(bytes).commands, undefined);
  assert.throws(() => auditCommands(replay(select.subarray(0, -1))), /单机重播/);
});

test('reads all commands in a packet and separates queueing from placement by player and yard', () => {
  const other = Buffer.from(place);
  other.writeUInt16LE((1 << 11) | 521);
  other.writeUInt32LE(99, 3);
  other.writeUInt32LE(0x89b86e3d, 8);
  const bytes = replay(queue, Buffer.from('21120a03ffff00ff', 'hex'), other, place);
  const result = auditReplay(bytes);
  assert.equal(result.commandCount, 4);
  assert.deepEqual(result.structures.map(c => [c.frame, c.id, c.player, c.producer, c.value]),
    [[42, 519, 2, 237, 0], [42, 521, 1, 99, 1], [42, 521, 2, 237, 1]]);
  assert.deepEqual(result.records, [
    { offset: bytes.lastIndexOf(place) + 17, x: 3541.1865234375, y: 2292.444091796875, z: 210, angle: Math.fround(Math.PI * .75) },
  ]);
  assert.deepEqual(auditReplay(replay(queue, queue)).records, []);
});

test('rejects incomplete or unrecognized replay data instead of reporting a missing command', () => {
  const valid = replay(place);
  const bad = Buffer.from(place);
  bad.writeFloatLE(NaN, 17);
  const wrongType = Buffer.from(place);
  wrongType[2] = 0;
  const count = Buffer.from(valid);
  count[count.lastIndexOf(place) - 4] = 2;
  for (const bytes of [place, valid.subarray(0, -1), replay(place.subarray(0, -1)),
    replay(queue.subarray(0, -3)), replay(bad), replay(wrongType), count]) {
    assert.throws(() => auditReplay(bytes), /单机重播/);
  }
});

const terrain = { name: 'test', width: 900, height: 900,
  landmarks: { oreNodes: [{ x: 100, y: 300, angle: 0 }] } };
const site = { kind: 'refinery', position: { x: 280, y: 300, z: 210 } };
function frame(seq, x, credits, extra = {}) {
  return JSON.stringify({ snapshot: { matchId: 'a', sequence: seq, capturedAt: 100 * seq,
    terrain: seq === 1 ? terrain : undefined, structures: [site], economy: { credits },
    observedUnits: [{ ownership: 'local', typeId: '0x2A196E71', id: '1', position: { x, y: 300, z: 210 } }],
    ...extra } });
}

test('counts round trips separately from cash, including receipts after leaving the dock', async () => {
  const [game] = await audit([frame(1, 270, 100), frame(2, 110, 100), frame(3, 110, 100),
    frame(4, 279, 100), frame(5, 211, 125), frame(6, 105, 125), frame(7, 280, 125)]);
  const t = game.trucks[0];
  assert.deepEqual([t.visits, t.returns, t.firstCycles[0].exit, game.firstIncrease], [2, 2, 5, 5]);
  assert.equal(t.firstCycles[0].closest.distance, 1);
});

test('tracks a missed return, bounds and orders without leaking evidence across matches', async () => {
  const [game, next] = await audit([frame(1, 250, 100), frame(2, 100, 100), frame(3, 177, 100),
    frame(4, -1, 100), JSON.stringify({ matchId: 'a', results: [{ status: 'submitted', action: { unitId: '1' } }] }),
    frame(1, 250, 200, { matchId: 'b' })]);
  const t = game.trucks[0];
  assert.deepEqual([t.returns, t.firstCycles[0].closest.distance, t.outside.frame, t.orders], [0, 103, 4, 1]);
  assert.equal(next.firstIncrease, undefined);
  assert.equal(next.trucks[0].orders, 0);
});

test('standing at the center does not imply income and missing samples break a continuous stay', async () => {
  const [game] = await audit([frame(1, 270, 100), frame(2, 100, 100), frame(3, 280, 100),
    frame(4, 280, 100), frame(5, 280, 100, { observedUnits: [] }), frame(6, 280, 100),
    frame(7, 280, 100, { structures: [] })]);
  assert.equal(game.firstIncrease, undefined);
  assert.equal(game.trucks[0].centerMs, 100);
});

test('measures the last departure only after reaching ore again, using capture time', async () => {
  const lines = [frame(1, 242.5, 100), frame(2, 110, 100), frame(4, 230, 100),
    frame(5, 280, 100), frame(6, 220, 125), frame(7, 256, 150), frame(8, 210, 150)];
  const [before] = await audit(lines);
  assert.equal(before.trucks[0].firstCycles[0].finalExit, undefined);
  const [after] = await audit([...lines, frame(12, 140, 150, { capturedAt: 1480 })]);
  const truck = after.trucks[0], c = truck.firstCycles[0];
  assert.equal(truck.spawnDistance, 37.5);
  assert.deepEqual([c.oreAfterSpawnMs, c.oreToDockMs, c.roundTripMs], [100, 200, 1280]);
  assert.deepEqual([c.nearCenter, c.exit, c.reentries, c.finalExit, c.nextOre], [5, 6, 1, 8, 12]);
  assert.equal(c.centerArc, undefined);
});

const factory = id => [{ id, typeId: '0x8ECE261C', ownership: 'local', position: site.position }];

test('does not count docking at a different refinery rebuilt in place', async () => {
  const [game] = await audit([
    frame(1, 0, 100, { buildings: factory('A'), observedUnits: [] }),
    frame(3, 242.5, 100, { buildings: factory('A') }),
    frame(5, 110, 100, { buildings: factory('A') }),
    frame(6, 250, 100, { buildings: factory('B') }),
  ]);
  const t = game.trucks[0];
  assert.deepEqual([t.refineryId, t.refineryFirst, t.spawnAfterRefineryMs, t.returns], ['A', 1, 200, 0]);
  assert.deepEqual(game.rebuilds, []);
});

test('attributes fresh trips to the rebuilt refinery when the old collector survives', async () => {
  const waiting = { id: '2', ownership: 'local', typeId: '0x2A196E71', position: { x: 195, y: 300, z: 210 } };
  const lines = [frame(1, 250, 100, { buildings: factory('A') }), frame(2, 110, 100, { buildings: factory('A') }),
    frame(3, 250, 100, { buildings: factory('A') }), frame(4, 110, 100, { buildings: [], structures: [] })];
  for (const x of [250, 110, 250, 210, 110, 250]) {
    const row = JSON.parse(frame(lines.length + 1, x, 100, { buildings: factory('B') }));
    row.snapshot.observedUnits.push(waiting);
    lines.push(JSON.stringify(row));
  }
  const [game] = await audit(lines);
  assert.deepEqual(game.trucks.map(t => [t.id, t.refineryId, t.returns]), [['1', 'A', 1], ['2', 'B', 0]]);
  assert.equal(game.rebuilds.length, 1);
  const [r] = game.rebuilds;
  assert.deepEqual([r.id, r.originalRefineryId, r.refineryId, r.refineryFirst, r.returns], ['1', 'A', 'B', 5, 2]);
  assert.deepEqual(r.firstCycles.map(c => [c.ore, c.dock, c.nextOre]), [[6, 7, 9], [9, 10, undefined]]);
  assert.equal(game.firstIncrease, undefined);
});

test('keeps separate replacements and ignores an enemy refinery at the same position', async () => {
  const [game] = await audit([frame(1, 250, 100, { buildings: factory('A') }),
    frame(2, 110, 100, { buildings: [{ ...factory('X')[0], ownership: 'enemy' }] }),
    frame(3, 110, 100, { buildings: factory('B') }),
    frame(4, 250, 100, { buildings: factory('C') }),
    frame(5, 110, 100, { buildings: factory('C') }),
    frame(6, 250, 100, { buildings: factory('C') })]);
  assert.deepEqual(game.rebuilds.map(r => [r.refineryId, r.visits, r.returns]), [['B', 1, 0], ['C', 1, 1]]);
});

test('fits a near-center turn in the ore axis and rejects gaps, outliers and stationary samples', async () => {
  const start = [frame(1, 242, 100), frame(2, 100, 100), frame(3, 280, 100)];
  async function arc(points) {
    const [game] = await audit([...start, ...points]);
    return game.trucks[0].firstCycles[0].centerArc;
  }
  const samples = Array.from({ length: 18 }, (_, i) => {
    const angle = i * Math.PI / 20;
    const position = { x: 250 + 30 * Math.cos(angle), y: 300 + 30 * Math.sin(angle), z: 210 };
    return frame(5 + i, 0, 100, { observedUnits: [{ id: '1', ownership: 'local', typeId: '0x2A196E71', position }] });
  });
  const fit = await arc(samples);
  assert.deepEqual([fit.center.along, Math.abs(fit.center.across), fit.radius, fit.maxError, fit.samples], [30, 0, 30, 0, 18]);
  assert.equal(await arc(samples.filter((_, i) => i < 5 || i > 8)), undefined);
  assert.equal(await arc(samples.map((p, i) => i === 4 ? frame(i + 5, 250, 100) : p)), undefined);
  assert.equal(await arc(samples.map((_, i) => frame(i + 5, 280, 100))), undefined);
});
