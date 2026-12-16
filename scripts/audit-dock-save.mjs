// Read-only comparison of TUC 1.12 skirmish saves. All offsets are relative
// to tagged records, except KOLB end positions which are absolute file offsets.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const chunk = Buffer.from('\x0fCHUNK_GameLogicKOLB', 'latin1');
const object = Buffer.from('06012dff2f94', 'hex');
// SAGE hashes of the lower-case XML IDs, little-endian, followed by KOLB.
const queue = Buffer.from('3a70b7af4b4f4c42', 'hex'); // ModuleTag_QueueDockBehavior
const contacts = Buffer.from('324f1e4a4b4f4c42', 'hex'); // ModuleTag_BuildingDestruction
const types = new Map([
  [0x8ece261c, 'AlliedRefinery'], [0x89b86e3d, 'AlliedPowerPlant'],
  [0x61a093f6, 'AlliedConstructionYard'], [0x356fa3a9, 'JapanConstructionYard'],
  [0x309480dd, 'JapanPowerPlant'], [0x04f32965, 'JapanBarracks'],
  [0x212445f1, 'OreNode'], [0x5d02b20c, 'JapanRefinery'], [0xc45aaeab, 'SovietRefinery'],
]);
const round = n => Math.round(n * 1000) / 1000;

function requireFormat(condition, what) {
  if (!condition) throw new Error('不支持或不完整的遭遇战存档 · ' + what);
}

function moduleBlock(record, start, key) {
  const i = record.indexOf(key);
  if (i < 0) return;
  requireFormat(i + 12 <= record.length && record.indexOf(key, i + 1) < 0, '模块标识');
  const end = record.readUInt32LE(i + 8) - start;
  requireFormat(end >= i + 12 && end <= record.length, '模块边界');
  return record.subarray(i + 12, end);
}

function vector(bytes, offset, stride = 4) {
  const v = [0, 1, 2].map(n => bytes.readFloatLE(offset + n * stride));
  requireFormat(v.every(Number.isFinite), '坐标');
  return v;
}

function inspectObject(record, start, type) {
  const id = record.readUInt32LE(19);
  const position = vector(record, 35, 16);
  const result = { id, type, position: position.map(round) };
  // First column of the object's 3x4 transform, independent of the dock's rotation.
  const [x, y] = vector(record, 23, 16);
  if (x || y) result.headingDegrees = round(Math.atan2(y, x) * 180 / Math.PI);
  const contact = moduleBlock(record, start, contacts);
  if (contact) {
    requireFormat(contact.length >= 23, '接触点');
    const count = contact.readUInt32LE(10);
    requireFormat(contact.length === 23 + count * 73, '接触点长度');
    result.contacts = count;
  }
  const dock = moduleBlock(record, start, queue);
  if (!dock) return result;
  // Do not assume variable-length or differently versioned records have the same layout.
  requireFormat(dock.length === 111 && dock.readUIntLE(0, 6) === 0x010101010101, '停靠模块');
  // Candidate QUE point count, not the current number of waiting trucks.
  result.queueCount = dock.readUInt32LE(6);
  const pivot = vector(dock, 45, 16);
  const relative = vector(dock, 81);
  const repeated = vector(dock, 93);
  // Unused docks have a zero transform. Report no derived position in that case.
  if (pivot.some(v => v !== 0) && pivot.every((v, i) => v === repeated[i])) {
    const implied = pivot.map((v, i) => v + relative[i]);
    result.pivot = pivot.map(round);
    result.relative = relative.map(round);
    result.impliedPosition = implied.map(round);
    result.radiusXY = round(Math.hypot(relative[0], relative[1]));
    result.distanceToSiteXY = round(Math.hypot(implied[0] - position[0], implied[1] - position[1]));
  }
  return result;
}

export function auditDockSave(bytes) {
  requireFormat(bytes.subarray(0, 4).toString('latin1') === 'RGMH', '文件头');
  const at = bytes.indexOf(chunk);
  const start = at + chunk.length;
  requireFormat(at >= 0 && start + 5 <= bytes.length && bytes[start + 4] === 3, 'GameLogic');
  const end = bytes.readUInt32LE(start);
  requireFormat(end > start + 4 && end <= bytes.length, 'GameLogic 边界');
  const rows = [];
  const ids = new Set();
  for (let pos = start + 5; pos < end;) {
    const marker = bytes.indexOf(object, pos);
    if (marker < 0 || marker + 10 > end) break;
    pos = marker + object.length;
    const k = marker - 8;
    if (k < start + 8 || bytes.toString('latin1', k, k + 4) !== 'KOLB') continue;
    const limit = bytes.readUInt32LE(k + 4);
    requireFormat(limit >= k + 71 && limit <= end, '对象边界');
    pos = limit;
    const template = bytes.readUInt32LE(marker + 6);
    const type = types.get(template);
    const record = bytes.subarray(k, limit);
    // Include other objects with the same contact module as independent controls.
    if (!type && !record.includes(contacts)) continue;
    const row = inspectObject(record, k, type ?? '0x' + template.toString(16).padStart(8, '0'));
    requireFormat(row.id === bytes.readUInt32LE(k - 4) && !ids.has(row.id), '对象 ID');
    ids.add(row.id);
    rows.push(row);
  }
  requireFormat(rows.length, '无可识别对象');
  return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length < 3) throw new Error('用法：node scripts/audit-dock-save.mjs <文件.RA3Skirmish> ...');
  for (const file of process.argv.slice(2)) {
    const bytes = await readFile(file);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    console.log(JSON.stringify({ sha256, objects: auditDockSave(bytes) }));
  }
}
