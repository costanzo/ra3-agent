// Read-only audit for Steam TUC 1.12. One Bot order may include selection
// messages. Never equate the number of messages with the number of actions.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { visitReplayCommands } from './replay-production.mjs';

const names = new Map([
  [1, 'end'], [501, 'select'], [502, 'select_silent'], [503, 'select_idle'],
  [504, 'clear_selection'], [505, 'deselect'], [506, 'create_team'], [507, 'select_team'],
  [508, 'add_team'], [509, 'remove_team'], [510, 'power'], [511, 'power_position'],
  [512, 'power_angle'], [513, 'power_object'], [514, 'rally'], [515, 'upgrade'],
  [516, 'cancel_upgrade'], [517, 'train'], [518, 'cancel_train'], [519, 'build'],
  [520, 'cancel_build'], [521, 'place'], [522, 'sell'], [523, 'exit'], [524, 'unload'],
  [525, 'attack'], [526, 'force_attack'], [527, 'force_attack_ground'], [528, 'enter'],
  [529, 'collect'], [530, 'dock'], [531, 'harvest'], [532, 'move'], [533, 'attack_move'],
  [534, 'force_move'], [535, 'waypoint'], [536, 'guard_position'], [537, 'guard_object'],
  [538, 'stop'], [539, 'scatter'], [545, 'logic_crc'], [552, 'repair_start'],
  [553, 'repair_stop'], [554, 'select_all'], [555, 'wall'], [556, 'formation_move'],
  [558, 'set_stance'], [559, 'order_mode'], [566, 'reverse_move'], [568, 'assault_move'], [583, 'camera_reset'], [590, 'select_protocol'],
]);

function value(bytes, { type, at, size }) {
  switch (type) {
    case 1: return bytes.readFloatLE(at);
    case 2: return bytes[at];
    case 7: return [0, 4, 8].map(i => bytes.readFloatLE(at + i));
    // Preserve the length but don't print embedded text or player data.
    case 10: case 11: return { bytes: size - 1 };
    default: return size <= 4 ? bytes.readUIntLE(at, size) : bytes.subarray(at, at + size).toString('hex');
  }
}

export function auditCommands(bytes, details = false) {
  const counts = new Map();
  const commands = [];
  const info = visitReplayCommands(bytes, ({ frame, player, id, offset, args }) => {
    const name = names.get(id) ?? 'unknown';
    const types = args.map(arg => arg.type);
    const key = [player, id, ...types].join(',');
    const row = counts.get(key) ?? { player, id, name, types, count: 0, first: frame };
    row.count++;
    row.last = frame;
    counts.set(key, row);
    if (details) commands.push({ frame, player, id, name, offset, types, values: args.map(a => value(bytes, a)) });
  });
  return { ...info, counts: [...counts.values()], ...(details && { commands }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const files = process.argv.slice(2).filter(arg => arg !== '--details');
  if (!files.length) throw new Error('用法：node scripts/audit-commands.mjs [--details] <重播.RA3Replay> ...');
  for (const file of files) {
    console.log(JSON.stringify({ file, ...auditCommands(await readFile(file), process.argv.includes('--details')) }));
  }
}
