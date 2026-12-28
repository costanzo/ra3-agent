import { observedEnemies, recorded } from './fixtures';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { brotliCompressSync } from 'node:zlib';
import { BattleObserver, buildingFor, isCurrent, type BattleFacts } from '../../advisor/src/facts';
import { readRecording, type RecordedObservation } from '../../advisor/src/recording';
import type { ReadyFrame } from '../../runtime/src/core/contracts';
import type { Snapshot, Terrain } from '../../sdk/src';

const matchId = 'PRIVATE_MATCH';
const health = { current: 100, max: 100 };
const position = { x: 0, y: 0, z: 0 };
const refinery = {
  ownership: 'local',
  id: 'PRIVATE_MINE',
  typeId: '0x8ECE261C',
  health,
  position,
  constructionYard: false,
} as const;
const contacts = [1, 2, 3].map(i => ({
  position: { x: 300, y: 400 },
  id: 'PRIVATE_UNIT' + i,
  typeId: '0xC3986ED4',
  health,
  playerId: 3,
}));
const own = {
  position,
  typeId: 'JavelinSoldier',
  id: 'PRIVATE_SOLDIER',
  health,
  playerId: 1,
  ownership: 'local',
  contained: false,
} as const;
const power = { generated: 150, consumed: 75 };
const economy = {
  credits: 5000,
  power,
  complete: true,
  remainingQueueCost: 0,
};
const terrain: Terrain = {
  name: 'PRIVATE_MAP',
  width: 500,
  height: 500,
  step: 500,
  columns: 2,
  rows: 2,
  elevations: [0, 1, 2, 3],
  waterHeight: 0,
};
const roster = { self: { id: 1, unitsComplete: true, buildingsComplete: true }, allies: [], enemies: [{ id: 3 }] };
const capabilities = { canBuild: false, canControl: false, canTrain: false };

function snapshot(at: number, override: Partial<Snapshot> = {}): Snapshot {
  return {
    capturedAt: at,
    sequence: at + 1,
    source: 'native',
    matchId,
    mode: 'observe',
    roster,
    units: [],
    observedUnits: [own, ...observedEnemies(override.enemies ?? contacts)],
    enemies: contacts,
    buildings: [refinery],
    capabilities,
    economy,
    terrain,
    yards: [],
    producers: [{ id: 'PRIVATE_HALL', available: false, costs: {}, queue: [] }],
    structures: [],
    ...override,
  };
}

function fact(facts: BattleFacts, id: string) {
  return facts.evidence.find(e => e.id === id)?.text ?? '';
}

test('advisor facts agree for a live frame without a Bot and recorded input and exclude hidden or untrusted data', () => {
  const frame: ReadyFrame = {
    matchId,
    ...capabilities,
    world: {
      matchId,
      sequence: 1,
      capturedAt: 0,
      source: 'native',
      roster,
      terrain,
      power,
      soldiers: new Map(),
      visibleEnemies: contacts,
      observedUnits: [own, ...observedEnemies(contacts)],
      buildings: [refinery],
      production: {
        ...economy,
        producers: new Map([['PRIVATE_HALL', { id: 'PRIVATE_HALL', options: new Map(), queue: [] }]]),
      },
    },
  };
  const live = new BattleObserver().observe(frame)!;
  const hidden = {
    ...contacts[0],
    typeId: 'TsunamiTank',
    localVisibility: 'hidden',
    ownership: 'enemy',
    contained: false,
  } as const;
  const enemies = [...contacts, hidden, { ...hidden, localVisibility: 'unknown' }, { ...contacts[0], contained: true }];
  const recorded = new BattleObserver().observe(
    snapshot(0, {
      observedUnits: [own, ...observedEnemies(contacts), hidden],
      enemies,
    }),
  )!;
  assert.deepEqual(recorded, live);
  assert.match(fact(live, 'enemy'), /天狗机甲×3/);
  assert.match(fact(live, 'army'), /标枪导弹兵×1/);
  assert.match(fact(live, 'power'), /余量 75/);
  assert.doesNotMatch(JSON.stringify(live.evidence), /PRIVATE|海啸坦克/);
  const untrusted = new BattleObserver().observe(
    snapshot(0, { enemies: [{ ...contacts[0], typeId: 'PRIVATE_CHAT' }] }),
  )!;
  assert.doesNotMatch(JSON.stringify(untrusted.evidence), /PRIVATE/);
});

test('local alerts locate the second mine relative to a single yard, preserving ordinals when observation order changes', () => {
  const o = new BattleObserver();
  const base = {
    ...refinery,
    constructionYard: true,
    id: 'yard',
    typeId: 'AlliedConstructionYard',
    position: { x: 800, y: 0 },
  };
  const first = { ...refinery, id: 'first', position: { x: 1100, y: 0 } };
  o.observe(snapshot(0, { buildings: [base, first] }));
  const second = { ...refinery, position: { x: 300, y: 400 } };
  const now = o.observe(snapshot(1000, { buildings: [second, first, base] }))!;
  assert.match(now.alerts[0].title, /二矿精炼厂（建造场左上方）/);
  assert.doesNotMatch(now.alerts[0].title, /z\d/);
  const multiple = o.observe(snapshot(2000, { buildings: [base, { ...base, id: 'yard2' }, first, second] }))!;
  assert.match(multiple.alerts[0].title, /二矿精炼厂/);
  assert.doesNotMatch(multiple.alerts[0].title, /左上/);
});

test('local warning precedes continuous two-second pressure, each building has its own timer and stable evidence', () => {
  const o = new BattleObserver();
  const start = o.observe(snapshot(0))!;
  assert.equal(start.alerts.length, 1);
  assert.deepEqual(start.pressure, []);
  const buildings = [{ ...refinery, id: 'second' }, refinery];
  o.observe(snapshot(1000, { buildings }));
  assert.deepEqual(o.observe(snapshot(1999, { buildings }))!.pressure, []);
  const first = o.observe(snapshot(2000, { buildings }))!;
  const id = first.pressure[0];
  assert.equal(first.pressure.length, 1);
  assert.equal(buildingFor(first, id), refinery.id);
  const both = o.observe(snapshot(3000, { buildings, economy: { ...economy, credits: 5120 } }))!;
  assert.equal(both.pressure.length, 2);
  assert.ok(isCurrent(first, both, [id, 'funds']));
  assert.ok(!isCurrent(first, both, ['invented']));
  assert.ok(!isCurrent(both, first, [id]));
  const lost = o.observe(snapshot(3100, { buildings: [buildings[0]] }))!;
  assert.ok(!isCurrent(first, lost, [id]));
  assert.equal(lost.pressure.length, 1);
  const safe = o.observe(snapshot(3200, { enemies: [] }))!;
  assert.ok(!isCurrent(first, safe, [id]));
  assert.deepEqual(safe.pressure, []);
  const fresh = o.observe(snapshot(3300))!;
  assert.deepEqual(fresh.pressure, []);
  assert.ok(!isCurrent(first, fresh, [id]));
  assert.deepEqual(o.observe(snapshot(5300))!.pressure, [id]);
});

test('anonymous buildings never receive inferred refinery numbers from other building types', () => {
  const buildings = [
    { ...refinery, id: undefined, constructionYard: true },
    { ...refinery, id: undefined },
  ];
  const sample = new BattleObserver().observe(snapshot(0, { buildings }))!;
  assert.match(fact(sample, 'a2'), /^精炼厂/);
});

test('dead, unconfirmed or distant contacts cannot accumulate pressure, nor can a missing or anonymous refinery', () => {
  for (const fields of [
    { buildings: [{ ...refinery, id: undefined }] },
    { buildings: [{ ...refinery, health: undefined }] },
    { buildings: [{ ...refinery, health: { ...health, current: 0 } }] },
    { buildings: [{ ...refinery, ownership: 'enemy' as const }] },
    { buildings: [{ ...refinery, typeId: 'AlliedBarracks' }] },
    { enemies: contacts.map(c => ({ ...c, health: undefined })) },
    { enemies: contacts.map(c => ({ ...c, health: { ...health, current: 0 } })) },
    { enemies: contacts.map(c => ({ ...c, position: { x: 300, y: 401 } })) },
  ]) {
    const o = new BattleObserver();
    o.observe(snapshot(0, fields));
    assert.deepEqual(o.observe(snapshot(2000, fields))!.pressure, []);
  }
});

test('baseline resets across time gaps, source changes, rewinds, explicit resets and new games, stale frames are ignored', () => {
  const o = new BattleObserver();
  o.observe(snapshot(0));
  const active = o.observe(snapshot(2000))!;
  assert.equal(o.observe(snapshot(2000)), undefined);
  assert.equal(o.observe(snapshot(1900)), undefined);
  assert.equal(o.observe(snapshot(2200))!.pressure.length, 1);
  for (const reset of [
    o.observe(snapshot(4700))!,
    o.observe(snapshot(4800), true)!,
    o.observe(snapshot(4500, { sequence: 5000 }))!,
    o.observe(snapshot(5100, { source: 'demo' }))!,
    o.observe(snapshot(0, { matchId: 'new' }))!,
  ]) {
    assert.ok(reset.baseline);
    assert.deepEqual(reset.pressure, []);
    assert.ok(!isCurrent(active, reset, ['funds']));
    assert.equal(fact(reset, 'trend'), '');
  }
});

test('unknown power and queues remain unknown, loss of sight only yields a time-bounded historical contact', () => {
  const o = new BattleObserver();
  const low = o.observe(snapshot(0, { economy: { ...economy, power: { ...power, generated: 0 } } }))!;
  assert.ok(low.alerts.some(row => row.evidence.includes('power')));
  const missing = {
    enemies: [],
    economy: { ...economy, credits: null, complete: false, power: undefined },
    producers: [{ id: 'p', available: false, costs: {}, queue: null }],
  };
  const after = o.observe(snapshot(1000, missing))!;
  for (const id of ['power', 'queue', 'funds']) assert.match(fact(after, id), /未知/);
  assert.match(fact(after, 'seen'), /1 秒前.*天狗机甲/);
  assert.doesNotMatch(fact(after, 'enemy'), /天狗机甲|阵亡/);
  assert.deepEqual(after.alerts, []);
  assert.ok(!isCurrent(low, after, ['power']));
  for (let t = 2000; t <= 30000; t += 1000) o.observe(snapshot(t, missing));
  const later = o.observe(snapshot(31000, missing))!;
  assert.equal(fact(later, 'seen'), '');
  assert.match(fact(later, 'trend'), /近 30 秒.*资金 未知/);
  assert.deepEqual(later.alerts, []);
});

test('queue idle warning and recent damage are based on sampled observations, not future results', () => {
  const o = new BattleObserver();
  const early = o.observe(snapshot(0, { enemies: [] }))!;
  for (let t = 1000; t < 30000; t += 1000) assert.deepEqual(o.observe(snapshot(t, { enemies: [] }))!.alerts, []);
  const now = o.observe(snapshot(30000, { buildings: [{ ...refinery, health: { ...health, current: 63 } }] }))!;
  assert.deepEqual(early.alerts, []);
  assert.match(fact(now, 'z1'), /100%→63%/);
  assert.ok(now.alerts.some(row => row.evidence.includes('queue')));
  const restored = o.observe(
    snapshot(31000, { producers: [{ id: 'p', queue: ['javelin'], available: true, costs: {} }] }),
  )!;
  assert.match(fact(restored, 'queue'), /标枪导弹兵/);
  assert.ok(!isCurrent(now, restored, ['queue']));
});

async function read(rows: unknown[], compressed = false) {
  const dir = await mkdtemp(join(tmpdir(), 'advisor-facts-'));
  const file = join(dir, compressed ? 'fixture.jsonl.br' : 'fixture.jsonl');
  try {
    const text = rows.map(row => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n');
    await writeFile(file, compressed ? brotliCompressSync(text) : text);
    const result: RecordedObservation[] = [];
    for await (const row of readRecording(file)) result.push(row);
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('advisor sees the same observations from raw and compressed recordings', async () => {
  const rows = [
    ...recorded({ snapshot: snapshot(0), results: [] }),
    { type: 'match_end', reason: 'left_match', matchId, results: [] },
  ];
  assert.deepEqual(await read(rows, true), await read(rows));
});

test('recording preserves the terrain of a discarded frame across resetEvents and handles explicit boundaries', async () => {
  const rows = await read([
    { snapshot: snapshot(0), results: [] },
    { type: 'discarded', matchId, sequence: 1, reason: '运行模式已切换' },
    { snapshot: snapshot(1, { terrain: undefined }), results: [], reuseTerrain: true, resetEvents: true },
    { type: 'arbitration', trace: { matchId, sequence: 2, candidates: [] } },
    { type: 'match_interrupted', matchId, results: [], reason: 'unknown' },
    ...recorded({ snapshot: snapshot(0), results: [] }),
    { type: 'match_end', reason: 'left_match', matchId, results: [] },
    ...recorded({ snapshot: snapshot(0), results: [] }),
  ]);
  assert.deepEqual(
    rows.map(row => row.start),
    [true, false, true, true],
  );
  assert.equal(rows[0].discarded, true);
  assert.ok(rows[1].resetEvents);
  assert.deepEqual(rows[1].snapshot.terrain, terrain);
  assert.strictEqual(rows[0].snapshot.terrain, rows[1].snapshot.terrain);
});

test('recordings reject cross-match terrain, mismatched decisions and malformed lines without copying raw input', async () => {
  const initial = { snapshot: snapshot(0), results: [] };
  const reuse = { snapshot: snapshot(1, { terrain: undefined }), results: [], reuseTerrain: true };
  await assert.rejects(
    read([...recorded(initial), { ...reuse, snapshot: { ...reuse.snapshot, matchId: 'other' } }]),
    /切局/,
  );
  await assert.rejects(read([initial]), /缺少仲裁/);
  await assert.rejects(read([...recorded(initial), { type: 'match_end', matchId, results: [] }]), /无效的对局边界/);
  await assert.rejects(read([initial, { type: 'discarded', matchId, sequence: 1 }]), /不匹配/);
  await assert.rejects(
    read([...recorded(initial), { type: 'match_end', reason: 'left_match', matchId, results: [] }, reuse]),
    /本局初始地形/,
  );
  await assert.rejects(read([initial, { type: 'discarded', sequence: 2, matchId }]), /不匹配/);
  await assert.rejects(read(['PRIVATE bad input']), /第 1 行 · 无法读取记录$/);
});
