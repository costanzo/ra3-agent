// Read-only TUC 1.12 single-player replay audit. Format reference:
// https://github.com/Abgetrennter/RA3-Replay-Format
// Keep replay frames separate from Runner snapshot sequence numbers.
const header = Buffer.from('RA3 REPLAY HEADER');
const build = Buffer.from('04010000000c000000740d0000e6640000', 'hex');
const envelope = Buffer.from('08000000434e433352504c00', 'hex');
const footer = Buffer.from('RA3 REPLAY FOOTER');
const widths = [4, 4, 1, 8, 4, 4, 4, 12, 4, 2];

function check(ok, field) {
  if (!ok) throw new Error('不支持或不完整的单机重播 · ' + field);
}

function bodyStart(bytes) {
  check(bytes.length >= 40 && bytes.subarray(0, 17).equals(header)
    && bytes.subarray(17, 34).equals(build), '版本');
  let p = 36;
  function skipString() {
    while (p + 2 <= bytes.length) {
      p += 2;
      if (bytes.readUInt16LE(p - 2) === 0) return;
    }
    check(false, '字符串');
  }
  for (let i = 0; i < 4; i++) skipString();
  const players = bytes[p++];
  check(players > 0 && players <= 12, '玩家数');
  for (let i = 0; i <= players; i++) { // players followed by the commentator
    p += 4;
    skipString();
  }
  check(bytes.subarray(p + 4, p + 16).equals(envelope), '信封');
  const length = bytes.readUInt32LE(p);
  check(length >= envelope.length && p + 8 + length < bytes.length, '信封长度');
  return p + 8 + length;
}

function packet(payload, start, frame, visit) {
  check(payload.length >= 5 && payload[0] === 1 && payload.readUIntLE(2, 3) === 0, '命令块');
  let p = 5;
  for (let i = 0; i < payload[1]; i++) {
    check(p + 2 <= payload.length, '命令头');
    const packed = payload.readUInt16LE(p);
    const id = packed & 0x7ff;
    const offset = start + p;
    p += 2;
    const args = [];
    while (true) {
      check(p < payload.length, '命令终止符');
      const group = payload[p++];
      if (group === 0xff) break;
      const type = group & 15;
      check(type <= 11, '参数类型');
      for (let j = 0; j <= (group >> 4); j++) {
        const size = type >= 10 ? 1 + payload[p] * (type === 10 ? 1 : 2) : widths[type];
        check(p + size <= payload.length, '参数越界');
        args.push({ type, at: start + p, size });
        p += size;
      }
    }
    visit({ frame, player: packed >>> 11, id, offset, args });
  }
  check(p === payload.length, '命令条数');
}

export function visitReplayCommands(bytes, visit) {
  let p = bodyStart(bytes);
  const end = bytes.length - bytes.readUInt32LE(bytes.length - 4) - 4;
  check(end >= p && end + 29 <= bytes.length && bytes.readUInt32LE(end) === 0x7fffffff
    && bytes.subarray(end + 4, end + 21).equals(footer), '结束标记');
  const result = { lastFrame: bytes.readUInt32LE(end + 21), commandCount: 0 };
  let previous = 0;
  while (p < end) {
    check(p + 13 <= end, '记录头');
    const frame = bytes.readUInt32LE(p);
    const size = bytes.readUInt16LE(p + 5);
    const next = p + 13 + size;
    check(frame >= previous && frame <= result.lastFrame && next <= end
      && bytes.readUInt32LE(next - 4) === 0, '记录边界');
    const kind = bytes[p + 4];
    check(kind === 1 || kind === 2, '记录类型');
    if (kind === 1) packet(bytes.subarray(p + 9, next - 4), p + 9, frame, command => {
      result.commandCount++;
      visit(command);
    });
    previous = frame;
    p = next;
  }
  check(previous === result.lastFrame && result.commandCount > 0, '结束帧');
  return result;
}

export function replayProduction(bytes) {
  const structures = [];
  const result = visitReplayCommands(bytes, ({ frame, player, id, args }) => {
    if (id !== 519 && id !== 521) return;
    const layout = args.map(a => a.type).join(',');
    check(layout === (id === 519 ? '4,0,0' : '4,0,0,7,1'), '非单座建筑命令');
    const row = { frame, player, id, producer: bytes.readUInt32LE(args[0].at),
      template: bytes.readUInt32LE(args[1].at), value: bytes.readInt32LE(args[2].at) };
    if (id === 521) {
      const at = args[3].at;
      const [x, y, z, angle] = [at, at + 4, at + 8, args[4].at].map(k => bytes.readFloatLE(k));
      check([x, y, z, angle].every(Number.isFinite), '放置坐标');
      row.placement = { offset: at, x, y, z, angle };
    }
    structures.push(row);
  });
  return { ...result, structures };
}
