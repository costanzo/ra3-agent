import test from 'node:test';
import assert from 'node:assert/strict';
import { audit, refineryRecords } from './audit-harvest.mjs';

test('recognizes a tagged Allied refinery placement, ignoring wrong buildings and truncated records', () => {
  const record = Buffer.from('101c26ce8e0100000007fc525d451b470f450000524301e4cb1640ff', 'hex');
  const other = Buffer.from(record);
  other[1] = 0;
  assert.deepEqual(refineryRecords(Buffer.concat([other, record, record.subarray(0, -1)])), [
    { offset: other.length + 10, x: 3541.1865234375, y: 2292.444091796875, z: 210, angle: Math.fround(Math.PI * .75) },
  ]);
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
