import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Action, Snapshot, Unit, UnitKind } from '@ra3-agent/sdk';
import { distance, rush } from '../../../examples/allied-infantry-rush/src/config';
import { Training } from '../../../examples/allied-infantry-rush/src/production';
import { Intelligence } from '../../../examples/allied-infantry-rush/src/intelligence';
import { BotProcess } from '../../../packages/runtime/src/bot/process';
import { runMatch } from '../../../packages/runtime/src/bot/scenario';
import { layout, parseSuite } from '../../../packages/runtime/src/bot/scenario-config';
import { replay } from '../../../packages/runtime/src/bot/replay';
import type { Recording, Step } from '../../../packages/runtime/src/bot/protocol';

const entry = resolve('examples/allied-infantry-rush/dist/bot.cjs');
const suite = parseSuite(JSON.parse(readFileSync('benchmarks/infantry-rush.json', 'utf8')));
const { origin, terrain } = layout(suite.cases[0], suite.seed);
const costs = { peacekeeper: 200, javelin: 300, attack_dog: 200 };
const producer = (id: string) => ({ id, available: true, costs, queue: [] });
const yard = { id: 'yard', ownership: 'local', position: origin, constructionYard: true } as const;
const target = { x: 1680, y: 1200 };
const base = { id: 'base', ownership: 'enemy', playerId: 2, position: target, constructionYard: true } as const;
const unit = (id: string, kind: UnitKind, position: Unit['position'] = origin): Unit => ({
  id, kind, position, available: true, stance: 'aggressive',
});
const wave = [...Array.from({ length: 5 }, (_, n) => unit('pk' + n, 'peacekeeper')),
  ...Array.from({ length: 4 }, (_, n) => unit('j' + n, 'javelin'))];

function snapshot(sequence: number, changes: Partial<Snapshot> = {}): Snapshot {
  return { matchId: 'rush', sequence, capturedAt: sequence * 500, mode: 'control', source: 'native',
    terrain, capabilities: { canBuild: true, canControl: true, canTrain: true, moveTo: true },
    roster: { self: { id: 1, unitsComplete: true }, allies: [], enemies: [{ id: 2 }] },
    units: [], observedUnits: [], enemies: [], buildings: [yard], constructionComplete: true,
    yards: [{ id: 'yard', available: true, position: origin, costs: { barracks: 500 }, queue: [] }],
    structures: [240, -240].map(dx => ({ kind: 'barracks', position: { ...origin, x: origin.x + dx } })),
    producers: [producer('a'), producer('b')],
    economy: { credits: 9000, complete: true, power: { generated: 50, consumed: 50 },
      owned: { peacekeeper: 0, javelin: 0 }, queued: { peacekeeper: 0, javelin: 0 }, remainingQueueCost: 0 },
    ...changes };
}

for (const config of suite.cases) test('two production queues, four mixed waves and deterministic replay · ' + config.name, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-rush-'));
  t.after(() => rm(dir, { recursive: true }));
  const rows: Recording[] = [];
  const result = await runMatch(entry, config.name, { config, seed: suite.seed, write: row => rows.push(row) });
  assert.equal(result.outcome, 'goal_met', JSON.stringify(result));
  assert.equal(result.credits, 0);
  assert.equal(result.units, 37);
  const frames = rows.filter((r): r is Step => !('type' in r)).map(s => s.snapshot);
  assert.ok(frames.some(s => s.producers.length === 2 && s.producers.every(p => p.queue?.length === 1)
    && s.economy.power?.generated === s.economy.power?.consumed));
  const actions = rows.flatMap(r => 'type' in r && r.type === 'arbitration'
    ? r.trace.candidates.filter(c => c.selected).map(c => ({ time: r.trace.validatedAt, a: c.action })) : []);
  assert.deepEqual(actions.filter(({ a }) => a.type === 'build' || a.type === 'place')
    .map(({ a }) => 'kind' in a && a.kind), Array(4).fill('barracks'));
  const train = actions.flatMap(({ a }) => a.type === 'train' ? [a.kind] : []);
  assert.equal(train[0], 'attack_dog');
  assert.equal(train.length, 37);
  assert.ok(actions.find(({ a }) => a.task?.id === 'scout')!.time <= 20000);
  assert.ok(actions.find(({ a }) => a.task?.source === 'wave-1/attack')!.time <= 55000);
  const file = join(dir, 'rush.jsonl');
  await writeFile(file, rows.map(r => JSON.stringify(r)).join('\n'));
  const launches: string[] = [];
  let matched = 0;
  await replay(entry, file, f => {
    if (f.matchesRecording) matched++;
    for (const log of f.logs.filter(l => l.includes('出击'))) {
      const name = log.split(' ')[0];
      const ids = f.squads!.find(g => g.id === name)!.memberIds;
      const kinds = frames[f.sequence - 1].units.filter(u => ids.includes(u.id)).map(u => u.kind);
      assert.equal(kinds.filter(k => k === 'peacekeeper').length, 5);
      assert.equal(kinds.filter(k => k === 'javelin').length, 4);
      launches.push(name);
    }
  });
  assert.equal(matched, config.frames);
  assert.deepEqual(launches, ['wave-1', 'wave-2', 'wave-3', 'wave-4']);
});

test('first dog, alternate barracks after refusal, late confirmation, casualties and queue budget', () => {
  const plan = new Training();
  const dog = plan.step(snapshot(1), true).action!;
  assert.ok(dog.type === 'train' && dog.kind === 'attack_dog' && dog.buildingId === 'a');
  plan.feedback({ id: 'a', status: 'rejected', action: dog });
  const alternate = plan.step(snapshot(2), true).action!;
  assert.ok(alternate.type === 'train' && alternate.kind === 'attack_dog' && alternate.buildingId === 'b');
  for (const status of ['submitted', 'unknown', 'confirmed'] as const) plan.feedback({ id: 'b', status, action: alternate });
  const seen = [unit('dog', 'attack_dog'), ...wave.slice(0, 5)];
  plan.step(snapshot(3, { units: seen }), true);
  const next = plan.step(snapshot(4), true).action!;
  assert.ok(next.type === 'train' && next.kind === 'javelin');
  const economy = { ...snapshot(5).economy, credits: 340, remainingQueueCost: 150 };
  assert.equal(plan.step(snapshot(5, { economy }), true).action, undefined);
  assert.equal(plan.step(snapshot(6, { producers: [{ ...producer('a'), queue: null }] }), true).action, undefined);
});

test('scout rules out a checked empty slot, remembers enemy buildings in fog and clears revisited sites', () => {
  const intel = new Intelligence();
  const slot = { x: 1100, y: 1200, slot: 3, z: 210 };
  const map = { ...terrain, landmarks: { starts: [...terrain.landmarks!.starts, slot], oreNodes: [] } };
  const check = (n: number, changes: Partial<Snapshot>) => intel.update(snapshot(n, { terrain: map, ...changes }), origin);
  assert.equal(check(1, {}).scout?.x, slot.x);
  const units = [unit('dog', 'attack_dog', slot)];
  check(2, { units });
  assert.equal(check(4, { units }).scout?.x, target.x);
  const turret = { ...base, id: 'vx', typeId: '0x89AE48EA', constructionYard: false, position: { x: 1900, y: 1200 } };
  assert.deepEqual(check(5, { buildings: [yard, base, turret] }).destination, turret.position);
  assert.deepEqual(check(60, {}).destination, turret.position);
  const inspect = { units: [unit('pk', 'peacekeeper', turret.position)] };
  check(61, inspect);
  assert.deepEqual(check(63, inspect).destination, base.position);
  assert.notEqual(check(64, { buildings: [yard, { ...base, health: { current: 0, max: 4000 } }] }).destination?.x, slot.x);
});

test('initial deployment, no partial launch, local defense, no recall after 90 s, manual release and final survivors', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const step = async (n: number, changes: Partial<Snapshot>) =>
    (await bot.step({ snapshot: snapshot(n, changes), results: [] })).actions;
  const deploy = await step(1, { yards: [], structures: [], buildings: [], producers: [],
    deployment: [{ id: 'mcv', position: origin, available: true }] });
  assert.equal(deploy[0].type, 'deploy');
  const source = (a: Action) => a.task?.source;
  assert.ok(!(await step(2, { units: wave.slice(0, 8) })).some(a => source(a) === 'wave-1/attack'));
  const intruder = { position: { x: 980, y: 1200 }, targetKind: 'infantry' as const };
  assert.ok((await step(3, { units: wave, enemies: [intruder] })).some(a => source(a) === 'wave-1/defend'));
  const launch = await step(4, { units: wave, buildings: [yard, base] });
  assert.equal(launch.filter(a => source(a) === 'wave-1/attack').length, 9);
  const next = await step(200, { units: [...wave, unit('new', 'peacekeeper')], manualUnits: ['pk0'], enemies: [intruder] });
  assert.ok(!next.some(a => 'unitId' in a && a.unitId === 'pk0'));
  assert.ok(next.some(a => source(a) === 'wave-1/attack'));
  assert.ok(next.some(a => source(a) === 'wave-2/defend'));
  const finish = await step(201, { units: [unit('new', 'peacekeeper')], producers: [], yards: [], structures: [] });
  assert.ok(finish.some(a => source(a) === 'wave-2/attack'));
});

test('attack preferences respect infantry and armor, native without weapon modes still uses stances', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const enemies = (['infantry', 'vehicle'] as const).map((targetKind, i) => ({
    id: targetKind, playerId: 2, targetKind, position: { x: 1550 + i * 15, y: 1200 }, health: { current: 50, max: 50 },
  }));
  await bot.step({ snapshot: snapshot(1, { units: wave }), results: [] });
  const units = wave.map(u => ({ ...u, position: { x: 1450, y: 1200 } }));
  const direct = await bot.step({ snapshot: snapshot(2, { units, enemies,
    capabilities: { ...snapshot(1).capabilities, directAttack: true } }), results: [] });
  const attacks = direct.actions.filter(a => a.type === 'attack');
  assert.equal(attacks.length, 9);
  for (const attack of attacks) assert.equal(attack.targetId, attack.unitId.startsWith('pk') ? 'infantry' : 'vehicle');
  const native = await bot.step({ snapshot: snapshot(3, { enemies, units: units.map(u => ({ ...u, stance: 'guard' })) }), results: [] });
  assert.ok(!native.actions.some(a => a.type === 'attack'));
  assert.equal(native.actions.filter(a => a.type === 'set_stance').length, 9);
  const stance = native.actions.find(a => a.type === 'set_stance')!;
  assert.equal(stance.stance, 'hold_ground');
  const next = await bot.step({ snapshot: snapshot(4, { units: wave.map(u => ({ ...u, stance: 'guard' })) }),
    results: [{ id: 'stance', action: stance, status: 'rejected' }] });
  const aggressive = next.actions.find(a => a.type === 'set_stance' && a.unitId === stance.unitId);
  assert.ok(aggressive?.type === 'set_stance' && aggressive.stance === 'aggressive');
  const retry = await bot.step({ snapshot: snapshot(5, { units: wave.map(u => ({ ...u, stance: 'guard' })) }),
    results: [{ id: 'next', action: aggressive, status: 'rejected' }] });
  assert.ok(retry.actions.some(a => a.type === 'move' && a.unitId === stance.unitId));
});

test('approach firing arcs, redirect deep moves and stop chasing once in range', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  await bot.step({ snapshot: snapshot(1, { units: wave }), results: [] });
  const enemies = [{ id: 'foe', playerId: 2, position: { x: 1460, y: 1200 } }];
  const step = async (n: number, units: Unit[]) => (await bot.step({
    snapshot: snapshot(n, { units, enemies }), results: [],
  })).actions.filter(a => a.type === 'move');
  const marching = (x: number) => wave.map(u => ({ ...u, position: { x, y: 1200 },
    movement: { state: 'moving', target } as const }));
  for (const [n, x] of [[2, 1150], [3, 1360]]) {
    const moves = await step(n, marching(x));
    assert.equal(moves.length, 9);
    for (const move of moves) {
      assert.ok(move.target && move.target.x < enemies[0].position.x);
      const radius = move.unitId.startsWith('pk') ? 110 : 180;
      assert.ok(Math.abs(distance(move.target, enemies[0].position) - radius) < 1);
    }
  }
  const stopped = wave.map(u => ({ ...u, position: { x: 1360, y: 1200 } }));
  assert.equal((await step(4, stopped)).length, 0);
  assert.equal((await step(5, stopped.map(u => ({ ...u, stance: 'hold_ground' })))).length, 0);
});

test('only hit peacekeepers raise shields, then resume fire even under sustained damage', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const step = async (n: number, hp: number, alternateMode: boolean, available = true) => {
    const units = wave.map(u => ({ ...u, alternateMode: u.id === 'pk0' && alternateMode,
      available: u.id !== 'pk0' || available, health: { current: u.id === 'pk0' ? hp : 100, max: 100 } }));
    return (await bot.step({ snapshot: snapshot(n, { units }), results: [] })).actions.filter(a => a.type === 'set_mode');
  };
  assert.deepEqual(await step(1, 95, false), []);
  assert.deepEqual(await step(2, 75, false, false), []);
  const up = await step(3, 75, false);
  assert.deepEqual(up.map(a => [a.unitId, a.alternate]), [['pk0', true]]);
  assert.deepEqual(await step(4, 65, true), []);
  assert.deepEqual((await step(7, 55, true)).map(a => [a.unitId, a.alternate]), [['pk0', false]]);
  assert.deepEqual(await step(8, 45, false), []);
  assert.equal((await step(15, 35, false))[0]?.alternate, true);
});

test('javelins lock visible buildings from range and restore missiles after losing sight', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const step = async (n: number, units: Unit[], visible = true, results: Step['results'] = []) =>
    (await bot.step({ snapshot: snapshot(n, { units, buildings: visible ? [yard, base] : [yard] }), results })).actions;
  const approach = wave.map(u => ({ ...u, alternateMode: false }));
  assert.ok(!(await step(1, approach)).some(a => a.type === 'set_mode'));
  const near = approach.map(u => ({ ...u, position: { x: 1500, y: 1200 } }));
  const modes = (await step(2, near)).filter(a => a.type === 'set_mode');
  assert.equal(modes.length, 4);
  assert.ok(modes.every(a => a.unitId.startsWith('j') && a.alternate));
  const locked = near.map(u => ({ ...u, alternateMode: u.kind === 'javelin' }));
  const shooting = await step(3, locked);
  assert.ok(!shooting.some(a => 'unitId' in a && a.unitId.startsWith('j')));
  const release = await step(4, locked, false);
  assert.equal(release.filter(a => a.type === 'set_mode' && !a.alternate).length, 4);
  const retry = await step(5, near, true, [{ id: 'failed', action: modes[0], status: 'rejected' }]);
  assert.ok(!retry.some(a => a.type === 'set_mode' && a.unitId === modes[0].unitId));
  assert.ok(!(await step(6, near.map(u => ({ ...u, alternateMode: undefined })))).some(a => a.type === 'set_mode'));
});

test('split ranks wait locally for support, then resume and steer around a failed approach', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const start = await bot.step({ snapshot: snapshot(1, { units: wave, buildings: [yard, base] }), results: [] });
  const order = start.actions.find(a => a.type === 'move' && a.unitId === 'pk0');
  assert.ok(order?.type === 'move' && order.target);
  const front = { ...wave[0], position: { x: 1200, y: 1200 }, movement: { state: 'moving', target: order.target } } as const;
  const close = await bot.step({ snapshot: snapshot(2, { units: [front, ...wave.slice(1)] }), results: [] });
  const slow = close.actions.find(a => a.type === 'move' && a.unitId === 'pk0');
  assert.ok(slow?.type === 'move' && slow.target && slow.target.x === 1270);
  const together = wave.map(u => ({ ...u, position: front.position }));
  const resumed = await bot.step({ snapshot: snapshot(3, { units: together }), results: [] });
  const resumedMove = resumed.actions.find(a => a.type === 'move' && a.unitId === 'pk0');
  assert.ok(resumedMove?.type === 'move' && resumedMove.target && resumedMove.target.x < target.x);
  assert.ok(Math.abs(distance(resumedMove.target, target) - rush.firingDistance.peacekeeper) < 1);
  const detour = await bot.step({ snapshot: snapshot(4, { units: [
    { ...front, movement: { state: 'failed', target: order.target } }, ...together.slice(1)] }), results: [] });
  const alternative = detour.actions.find(a => a.type === 'move' && a.unitId === 'pk0');
  assert.ok(alternative?.type === 'move' && alternative.target && distance(alternative.target, order.target) > 30);
  assert.ok(Math.abs(distance(alternative.target, target) - rush.firingDistance.peacekeeper) < 1);
});
