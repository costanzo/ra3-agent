import test from 'node:test';
import assert from 'node:assert/strict';
import { auditDockSave } from './audit-dock-save.mjs';

// Synthetic records, no game assets. The containing block and nested modules
// deliberately start at unaligned addresses.
function fixture(count, offset) {
  const head = Buffer.from('RGMH----\x0fCHUNK_GameLogicKOLB', 'latin1');
  const block = head.length + 11;
  const queue = block + 77, contact = queue + 123;
  const bytes = Buffer.alloc(contact + 35 + count * 73);
  head.copy(bytes);
  bytes.writeUInt32LE(bytes.length, head.length);
  bytes[head.length + 4] = 3;
  bytes.writeUInt32LE(248, block - 4);
  bytes.write('KOLB', block);
  bytes.writeUInt32LE(bytes.length, block + 4);
  bytes.write('06012dff2f941c26ce8e01', block + 8, 'hex');
  bytes.writeUInt32LE(248, block + 19);
  bytes.write('3a70b7af4b4f4c42', queue, 'hex');
  bytes.writeUInt32LE(contact, queue + 8);
  bytes.fill(1, queue + 12, queue + 18);
  bytes.writeUInt32LE(count ? 6 : 0, queue + 18);
  for (const [i, n] of [300, 450, 210].entries()) {
    bytes.writeFloatLE(n, block + 35 + i * 16);
    const pivot = i === 0 ? n + 30 : n;
    bytes.writeFloatLE(pivot, queue + 57 + i * 16);
    bytes.writeFloatLE(pivot, queue + 105 + i * 4);
  }
  bytes.writeFloatLE(offset, queue + 93);
  bytes.write('324f1e4a4b4f4c42', contact, 'hex');
  bytes.writeUInt32LE(bytes.length, contact + 8);
  bytes.writeUInt32LE(count, contact + 22);
  return { bytes, block, queue, contact };
}

test('distinguishes an offset to the building center from an offset near the pivot', () => {
  for (const [count, offset, expected] of [[0, -30, [0, 0, 30, 0]], [7, 1, [6, 7, 1, 31]]]) {
    const { bytes } = fixture(count, offset);
    const before = Buffer.from(bytes);
    const [row] = auditDockSave(bytes);
    assert.equal(row.id, 248);
    assert.deepEqual([row.queueCount, row.contacts, row.radiusXY, row.distanceToSiteXY], expected);
    assert.deepEqual(bytes, before);
  }
});

test('does not infer a position from inactive or inconsistent transforms', () => {
  const { bytes, queue } = fixture(7, 1);
  bytes.writeFloatLE(0, queue + 105);
  assert.equal(auditDockSave(bytes)[0].impliedPosition, undefined);
  bytes.fill(0, queue + 57, queue + 117);
  assert.equal(auditDockSave(bytes)[0].impliedPosition, undefined);
});

test('reads building orientation separately from the dock and keeps non-refinery controls', () => {
  for (const sign of [1, -1]) {
    const { bytes, block, queue } = fixture(7, 1);
    bytes.writeFloatLE(-sign * Math.SQRT1_2, block + 23);
    bytes.writeFloatLE(sign * Math.SQRT1_2, block + 39);
    assert.equal(auditDockSave(bytes)[0].headingDegrees, sign > 0 ? 135 : -45);
    bytes.writeUInt32LE(0x1234, block + 14);
    bytes.writeUInt32LE(0, queue);
    const [control] = auditDockSave(bytes);
    assert.equal(control.type, '0x00001234');
    assert.equal(control.contacts, 7);
    assert.equal(control.queueCount, undefined);
  }
});

test('keeps both objects separate when the manual and automatic sites swap creation order', () => {
  for (const first of [0, 7]) {
    const a = fixture(first, first ? 1 : -30);
    const b = fixture(7 - first, first ? -30 : 1);
    const shift = a.bytes.length - (b.block - 4);
    const bytes = Buffer.concat([a.bytes, b.bytes.subarray(b.block - 4)]);
    bytes.writeUInt32LE(bytes.length, a.block - 11);
    bytes.writeUInt32LE(254, b.block - 4 + shift);
    bytes.writeUInt32LE(254, b.block + 19 + shift);
    for (const at of [b.block + 4, b.queue + 8, b.contact + 8]) {
      bytes.writeUInt32LE(b.bytes.readUInt32LE(at) + shift, at + shift);
    }
    assert.deepEqual(auditDockSave(bytes).map(r => [r.id, r.contacts, r.distanceToSiteXY]),
      [[248, first, first ? 31 : 0], [254, 7 - first, first ? 0 : 31]]);
  }
});

test('rejects incomplete, cross-object, unknown and invalid records', () => {
  const { bytes, block, queue, contact } = fixture(0, -30);
  assert.throws(() => auditDockSave(bytes.subarray(0, -1)), /GameLogic/);
  for (const [at, value] of [[block - 4, 249], [queue + 8, bytes.length + 1],
    [queue + 12, 2], [queue + 93, 0x7fc00000], [contact + 22, 7]]) {
    const damaged = Buffer.from(bytes);
    damaged.writeUInt32LE(value, at);
    assert.throws(() => auditDockSave(damaged), /遭遇战存档/);
  }
});
